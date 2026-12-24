// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT,
  DEFAULT_TARGET_MARGIN_PERCENT,
  computeItemMargin,
  suggestSalePriceForTarget,
  isMarginAlertIgnored,
  getMarginAlerts,
  diffPurchasePriceChanges,
  getMarginAlertsAfterPurchase,
} from '../core/inventory/marginAlerts.ts';
import type { InventoryItem } from '../models/item.ts';

function makeItem(overrides: Partial<InventoryItem> = {}): InventoryItem {
  return {
    id: 'ITM-1',
    name: 'GI Pipe 1 Inch',
    hsnSacCode: '7306',
    category: 'Plumbing',
    unit: 'PCS',
    salePrice: 100,
    purchasePrice: 80,
    gstRate: 18,
    currentStock: 10,
    minStockAlert: 2,
    isActive: true,
    isDisabled: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('marginAlerts pure domain module', () => {
  it('exports default threshold and target margin constants', () => {
    expect(DEFAULT_MARGIN_ALERT_THRESHOLD_PERCENT).toBe(5);
    expect(DEFAULT_TARGET_MARGIN_PERCENT).toBe(15);
  });

  describe('computeItemMargin', () => {
    it('computes margin percent and amount for normal profitable items', () => {
      const result = computeItemMargin({ purchasePrice: 80, salePrice: 100 });
      expect(result.marginAmount).toBe(20);
      expect(result.marginPercent).toBeCloseTo(20, 6);
    });

    it('returns zeros when salePrice is zero or negative', () => {
      expect(computeItemMargin({ purchasePrice: 80, salePrice: 0 })).toEqual({
        marginPercent: 0,
        marginAmount: 0,
      });
      expect(computeItemMargin({ purchasePrice: 80, salePrice: -10 })).toEqual({
        marginPercent: 0,
        marginAmount: 0,
      });
    });

    it('returns negative margin when purchasePrice exceeds salePrice', () => {
      const result = computeItemMargin({ purchasePrice: 120, salePrice: 100 });
      expect(result.marginAmount).toBe(-20);
      expect(result.marginPercent).toBeCloseTo(-20, 6);
    });
  });

  describe('suggestSalePriceForTarget', () => {
    it('computes rounded target sale price using default and custom margin targets', () => {
      expect(suggestSalePriceForTarget(85)).toBe(100);
      expect(suggestSalePriceForTarget(100)).toBe(117.65);
      expect(suggestSalePriceForTarget(80, 20)).toBe(100);
    });

    it('guards against targetPercent >= 100', () => {
      expect(suggestSalePriceForTarget(100, 100)).toBe(0);
      expect(suggestSalePriceForTarget(100, 120)).toBe(0);
    });

    it('guards against purchasePrice <= 0', () => {
      expect(suggestSalePriceForTarget(0, 15)).toBe(0);
      expect(suggestSalePriceForTarget(-50, 15)).toBe(0);
    });
  });

  describe('getMarginAlerts', () => {
    it('filters inactive, disabled, zero purchase, and zero sale items and respects threshold', () => {
      const items: InventoryItem[] = [
        makeItem({ id: 'healthy', name: 'Healthy Item', purchasePrice: 80, salePrice: 100 }), // 20%
        makeItem({ id: 'boundary', name: 'Exact Boundary', purchasePrice: 95, salePrice: 100 }), // 5% (not < 5)
        makeItem({ id: 'low-b', name: 'Beta Bolt', purchasePrice: 97, salePrice: 100 }), // 3%
        makeItem({ id: 'low-a', name: 'Alpha Bolt', purchasePrice: 97, salePrice: 100 }), // 3% (name tiebreak)
        makeItem({ id: 'neg', name: 'Loss Valve', purchasePrice: 110, salePrice: 100 }), // -10%
        makeItem({ id: 'inactive', name: 'Inactive Item', purchasePrice: 99, salePrice: 100, isActive: false }),
        makeItem({ id: 'disabled', name: 'Disabled Item', purchasePrice: 99, salePrice: 100, isDisabled: true }),
        makeItem({ id: 'zero-buy', name: 'Zero Purchase', purchasePrice: 0, salePrice: 100 }),
        makeItem({ id: 'zero-sale', name: 'Zero Sale', purchasePrice: 90, salePrice: 0 }),
      ];

      const alerts = getMarginAlerts(items);
      expect(alerts.map((a) => a.item.id)).toEqual(['neg', 'low-a', 'low-b']);
      expect(alerts[0].marginPercent).toBeCloseTo(-10, 6);
      expect(alerts[0].suggestedSalePrice).toBe(suggestSalePriceForTarget(110));

      // Custom threshold includes healthy 20% item only if threshold > 20
      const strictAlerts = getMarginAlerts(items, 25);
      expect(strictAlerts.map((a) => a.item.id)).toEqual(['neg', 'low-a', 'low-b', 'boundary', 'healthy']);
    });
  });

  describe('diffPurchasePriceChanges and getMarginAlertsAfterPurchase', () => {
    it('detects only items whose purchasePrice actually changed', () => {
      const prev: InventoryItem[] = [
        makeItem({ id: 'a', purchasePrice: 80, salePrice: 100 }),
        makeItem({ id: 'b', purchasePrice: 98, salePrice: 100 }),
        makeItem({ id: 'c', purchasePrice: 70, salePrice: 100 }),
      ];
      const next: InventoryItem[] = [
        makeItem({ id: 'a', purchasePrice: 96, salePrice: 100 }), // changed -> 4% margin (alert)
        makeItem({ id: 'b', purchasePrice: 98, salePrice: 100 }), // unchanged (still 2%, NOT in after-purchase)
        makeItem({ id: 'c', purchasePrice: 85, salePrice: 100 }), // changed -> 15% margin (healthy, no alert)
        makeItem({ id: 'new', purchasePrice: 99, salePrice: 100 }), // brand new, no previous item
      ];

      const diff = diffPurchasePriceChanges(prev, next);
      expect(diff.map((d) => ({ id: d.item.id, old: d.oldPurchasePrice, next: d.newPurchasePrice }))).toEqual([
        { id: 'a', old: 80, next: 96 },
        { id: 'c', old: 70, next: 85 },
      ]);

      const postAlerts = getMarginAlertsAfterPurchase(prev, next);
      expect(postAlerts).toHaveLength(1);
      expect(postAlerts[0].item.id).toBe('a');
      expect(postAlerts[0].oldPurchasePrice).toBe(80);
      expect(postAlerts[0].marginPercent).toBeCloseTo(4, 6);
    });
  });

  describe('marginAlertIgnoredFor signature', () => {
    it('suppresses alert when marginAlertIgnoredFor matches current purchasePrice and salePrice', () => {
      const ignoredItem = makeItem({
        id: 'ign-1',
        purchasePrice: 98,
        salePrice: 100,
        marginAlertIgnoredFor: { purchasePrice: 98, salePrice: 100 },
      });
      expect(isMarginAlertIgnored(ignoredItem)).toBe(true);
      expect(getMarginAlerts([ignoredItem])).toHaveLength(0);
    });

    it('re-triggers alert when purchasePrice or salePrice changes after ignore', () => {
      const purchaseChanged = makeItem({
        id: 'ign-2',
        purchasePrice: 99,
        salePrice: 100,
        marginAlertIgnoredFor: { purchasePrice: 98, salePrice: 100 },
      });
      const saleChanged = makeItem({
        id: 'ign-3',
        purchasePrice: 98,
        salePrice: 99,
        marginAlertIgnoredFor: { purchasePrice: 98, salePrice: 100 },
      });

      expect(isMarginAlertIgnored(purchaseChanged)).toBe(false);
      expect(isMarginAlertIgnored(saleChanged)).toBe(false);
      expect(getMarginAlerts([purchaseChanged, saleChanged]).map((a) => a.item.id)).toEqual([
        'ign-2',
        'ign-3',
      ]);
    });
  });
});
