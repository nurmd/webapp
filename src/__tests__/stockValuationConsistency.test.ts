// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  computeCanonicalStockValuation,
  computeItemStockValuation,
} from '../core/inventory/stockValuation.ts';
import {
  aggregateStockValuation,
  computeTradingProfitAndStockSummary,
} from '../components/Reports/utils/reportAggregations.ts';
import type { InventoryItem } from '../models/item.ts';

describe('Canonical Stock Valuation Consistency (Phase 3)', () => {
  const items: InventoryItem[] = [
    {
      id: 'ITM-PUTTY',
      name: 'PUTTY',
      hsnSacCode: '3214',
      category: 'Construction',
      unit: 'BAG',
      subUnit: 'KGS',
      subUnitFactor: 40,
      salePrice: 690,
      purchasePrice: 648,
      gstRate: 18,
      currentStock: 4376.999, // long fractional stock in base unit (KGS)
      minStockAlert: 40,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'ITM-NEG',
      name: 'NEGATIVE STOCK ITEM',
      hsnSacCode: '3208',
      category: 'Paint',
      unit: 'LTR',
      salePrice: 500,
      purchasePrice: 300,
      gstRate: 18,
      currentStock: -10, // must count as alert but NOT subtract valuation
      minStockAlert: 5,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'ITM-DIS',
      name: 'DISABLED ITEM',
      hsnSacCode: '3208',
      category: 'Paint',
      unit: 'PCS',
      salePrice: 1000,
      purchasePrice: 800,
      gstRate: 18,
      currentStock: 50,
      minStockAlert: 5,
      isDisabled: true, // must be excluded from valuation and counts
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ];

  it('produces identical rounded valuation across canonical helper, aggregateStockValuation, and trading summary', () => {
    const puttyVal = computeItemStockValuation(items[0]);
    expect(puttyVal.purchaseValue).toBe(70907.38); // round2((4376.999 / 40) * 648)

    const negVal = computeItemStockValuation(items[1]);
    expect(negVal.purchaseValue).toBe(0);
    expect(negVal.saleValue).toBe(0);

    const disVal = computeItemStockValuation(items[2]);
    expect(disVal.isActive).toBe(false);
    expect(disVal.purchaseValue).toBe(0);

    const canonical = computeCanonicalStockValuation(items);
    const reportVal = aggregateStockValuation(items);
    const trading = computeTradingProfitAndStockSummary([], [], [], items);

    expect(canonical.totalItems).toBe(2);
    expect(canonical.negativeStockCount).toBe(1);
    expect(canonical.needRestockCount).toBe(1);
    expect(canonical.totalPurchaseValue).toBe(70907.38);
    expect(reportVal.purchaseValuation).toBe(canonical.totalPurchaseValue);
    expect(trading.closingStockValue).toBe(canonical.totalPurchaseValue);
  });
});
