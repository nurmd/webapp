import type { ItemPriceMode } from './item.ts';

export interface DocumentGridRow {
  id?: string;
  itemId: string;
  name: string;
  description?: string;
  hsnSacCode: string;
  quantity: number;
  unit: string;
  subUnit?: string;
  subUnitQuantity?: number;
  priceTier?: 'RETAIL' | 'SEMI_WHOLESALE' | 'WHOLESALE';
  unitPrice: number;
  unitPriceInclusive?: number;
  priceMode?: ItemPriceMode;
  mrp?: number;
  discountPercent: number;
  discountAmount?: number;
  gstRate: number;
  cessRate?: number;
  totalAmount?: number;
  purchasePrice?: number;
  purchasePriceUnit?: string;
  unitCost?: number;
  lineCogs?: number;
  lineProfit?: number;
}

export type GridRow = DocumentGridRow;
export type PurchaseGridRow = DocumentGridRow;
