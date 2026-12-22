import { Invoice, InvoiceItemEntry } from '../../../models/invoice.ts';
import { PurchaseBill } from '../../../models/purchase.ts';
import { Expense, ExpenseCategory } from '../../../models/expense.ts';
import { InventoryItem } from '../../../models/item.ts';
import { computeAgingBreakdown, AgingBreakdownResult, AgingBucket } from '../../../core/accounting/aging.ts';
import { DatePreset, getDateFilterBounds } from '../../../core/utils/dateFilters.ts';
import { getLineBaseQuantity, convertQuantityFromBase } from '../../../core/inventory/stockEngine.ts';
import { round2 } from '../../../core/gst/pricing.ts';
import { computeCanonicalStockValuation } from '../../../core/inventory/stockValuation.ts';

export const ALL_EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'Rent & Utilities',
  'Electricity & Water',
  'Transport & Logistics',
  'Salaries & Wages',
  'Packaging & Courier',
  'Repairs & Maintenance',
  'Tea, Coffee & Refreshments',
  'Marketing & Advertising',
  'Software & Telecom',
  'General Operational',
];

export interface BillProfitResult {
  cogs: number;
  grossProfit: number;
  marginPct: number;
}

export interface SignedBillProfitResult extends BillProfitResult {
  taxableAmount: number;
  taxAmount: number;
  grandTotal: number;
  multiplier: 1 | -1;
  isCreditNote: boolean;
}

export interface InvoiceLineProfitResult {
  baseQty: number;
  primaryQty: number;
  unitCost: number;
  lineCogs: number;
  lineProfit: number;
}

/**
 * Calculates line-level base quantity, primary quantity, unit cost (per billed line unit),
 * total line COGS, and line profit.
 *
 * Snapshot-first: prefers immutable cost/profit snapshots persisted on the invoice line;
 * falls back to stored line purchasePrice or matched catalog purchasePrice for legacy lines.
 */
export function calculateInvoiceLineProfit(
  line: InvoiceItemEntry,
  matchedItem?: InventoryItem
): InvoiceLineProfitResult {
  const safeQty = typeof line.quantity === 'number' && Number.isFinite(line.quantity) ? line.quantity : 0;
  const taxable = typeof line.taxableAmount === 'number' && Number.isFinite(line.taxableAmount) ? line.taxableAmount : 0;
  const baseQty = getLineBaseQuantity(line, matchedItem);
  const primaryQty = matchedItem
    ? convertQuantityFromBase(baseQty, line.purchasePriceUnit || matchedItem.unit, matchedItem)
    : safeQty;

  const hasSnapshotCogs = typeof line.lineCogs === 'number' && Number.isFinite(line.lineCogs);
  const hasSnapshotUnitCost = typeof line.unitCost === 'number' && Number.isFinite(line.unitCost);

  if (hasSnapshotCogs && hasSnapshotUnitCost) {
    const lineCogs = round2(line.lineCogs!);
    const unitCost = round2(line.unitCost!);
    const lineProfit = typeof line.lineProfit === 'number' && Number.isFinite(line.lineProfit)
      ? round2(line.lineProfit)
      : round2(taxable - lineCogs);
    return {
      baseQty,
      primaryQty,
      unitCost,
      lineCogs,
      lineProfit,
    };
  }

  const costPrice = typeof line.purchasePrice === 'number' && Number.isFinite(line.purchasePrice)
    ? line.purchasePrice
    : (matchedItem?.purchasePrice ?? 0);

  const lineCogs = round2(primaryQty * costPrice);
  const unitCost = safeQty > 0 ? round2(lineCogs / safeQty) : 0;
  const lineProfit = round2(taxable - lineCogs);

  return {
    baseQty,
    primaryQty,
    unitCost,
    lineCogs,
    lineProfit,
  };
}

export interface ItemWiseSalesSummary {
  itemId: string;
  name: string;
  hsnCode: string;
  unit: string;
  quantitySold: number;
  taxableRevenue: number;
  taxAmount: number;
  grossSalesAmount: number;
  totalCogs: number;
  grossProfit: number;
  marginPct: number;
  currentStock: number;
}

export interface StockValuationSummary {
  totalItems: number;
  totalQuantity: number;
  purchaseValuation: number;
  saleValuation: number;
  potentialGrossProfit: number;
  potentialMarginPct: number;
  needRestockCount: number;
  lowStockCount: number;
  outOfStockCount: number;
  negativeStockCount: number;
}

export interface ExpenseCategorySummary {
  category: ExpenseCategory | string;
  count: number;
  taxableAmount: number;
  taxAmount: number;
  totalAmount: number;
  percentageShare: number;
  itcClaimable: number;
}

export interface ExpenseAggregationsResult {
  categories: ExpenseCategorySummary[];
  totalExpense: number;
  totalTaxable: number;
  totalTax: number;
  cashOutflow: number;
  bankOutflow: number;
  totalItc: number;
}

export interface Gstr3bSummary {
  outwardTaxable: number;
  outwardCgst: number;
  outwardSgst: number;
  outwardIgst: number;
  outwardCess: number;
  totalOutwardTax: number;
  itcCgst: number;
  itcSgst: number;
  itcIgst: number;
  itcCess: number;
  totalItc: number;
  ineligibleItc175: number;
  ineligibleItcOthers: number;
  netCgstPayable: number;
  netSgstPayable: number;
  netIgstPayable: number;
  netCessPayable: number;
  netCashPayable: number;
}

/**
 * Calculates Cost of Goods Sold (COGS), Gross Profit, and Margin % for an individual invoice.
 * Always returns positive document magnitudes (callers apply -1 for CREDIT_NOTE).
 *
 * Snapshot-first: prefers persisted invoice-level profit snapshot when present;
 * otherwise sums `calculateInvoiceLineProfit` across all lines so totals and expanded lines never diverge.
 */
export function calculateBillProfit(
  invoice: Invoice,
  itemsMap: Map<string, InventoryItem>
): BillProfitResult {
  // Use taxable amount as net sales revenue
  const revenue = typeof invoice.totalTaxableAmount === 'number' && Number.isFinite(invoice.totalTaxableAmount)
    ? invoice.totalTaxableAmount
    : ((invoice.grandTotal || 0) - (invoice.totalTax || 0));

  const hasInvoiceSnapshot =
    typeof invoice.profitSnapshotVersion === 'number' &&
    invoice.profitSnapshotVersion >= 1 &&
    typeof invoice.totalCogs === 'number' &&
    Number.isFinite(invoice.totalCogs);

  if (hasInvoiceSnapshot) {
    const cogs = round2(invoice.totalCogs!);
    const grossProfit = typeof invoice.grossProfit === 'number' && Number.isFinite(invoice.grossProfit)
      ? round2(invoice.grossProfit)
      : round2(revenue - cogs);
    const marginPct = typeof invoice.profitMarginPct === 'number' && Number.isFinite(invoice.profitMarginPct)
      ? round2(invoice.profitMarginPct)
      : (revenue > 0 ? round2((grossProfit / revenue) * 100) : 0);
    return {
      cogs,
      grossProfit,
      marginPct,
    };
  }

  let cogs = 0;

  for (const line of invoice.items || []) {
    const matchedItem = line.itemId
      ? itemsMap.get(line.itemId)
      : (line.name ? itemsMap.get(line.name.toLowerCase()) : undefined);
    cogs += calculateInvoiceLineProfit(line, matchedItem).lineCogs;
  }

  cogs = round2(cogs);
  const grossProfit = round2(revenue - cogs);
  const marginPct = revenue > 0 ? round2((grossProfit / revenue) * 100) : 0;

  return {
    cogs,
    grossProfit,
    marginPct,
  };
}

/**
 * Signed wrapper around `calculateBillProfit` that treats CREDIT_NOTE as a contra document (-1).
 */
export function calculateSignedBillProfit(
  invoice: Invoice,
  itemsMap: Map<string, InventoryItem>
): SignedBillProfitResult {
  const isCreditNote = invoice.invoiceType === 'CREDIT_NOTE';
  const multiplier: 1 | -1 = isCreditNote ? -1 : 1;
  const base = calculateBillProfit(invoice, itemsMap);
  const rawTaxable = typeof invoice.totalTaxableAmount === 'number' && Number.isFinite(invoice.totalTaxableAmount)
    ? invoice.totalTaxableAmount
    : ((invoice.grandTotal || 0) - (invoice.totalTax || 0));
  const rawTax = invoice.totalTax || 0;
  const rawGrand = invoice.grandTotal || 0;

  return {
    taxableAmount: round2(rawTaxable * multiplier),
    taxAmount: round2(rawTax * multiplier),
    grandTotal: round2(rawGrand * multiplier),
    cogs: round2(base.cogs * multiplier),
    grossProfit: round2(base.grossProfit * multiplier),
    marginPct: round2(base.marginPct * multiplier),
    multiplier,
    isCreditNote,
  };
}

/**
 * Aggregates Item-Wise Sales across all non-cancelled sales invoices in the selected period.
 */
export function aggregateItemWiseSales(
  invoices: Invoice[],
  itemsMap: Map<string, InventoryItem>
): ItemWiseSalesSummary[] {
  const map = new Map<string, ItemWiseSalesSummary>();

  for (const inv of invoices) {
    if (inv.isCancelled) continue;

    // Credit notes reduce quantity and revenue, Debit notes increase them
    const isCreditNote = inv.invoiceType === 'CREDIT_NOTE';
    const isDebitNote = inv.invoiceType === 'DEBIT_NOTE';
    const multiplier = isCreditNote ? -1 : 1;

    for (const line of inv.items || []) {
      const key = line.itemId || line.name;
      const matched = line.itemId ? itemsMap.get(line.itemId) : (line.name ? itemsMap.get(line.name.toLowerCase()) : undefined);
      const lineMetrics = calculateInvoiceLineProfit(line, matched);
      const primaryStock = matched ? convertQuantityFromBase(matched.currentStock, matched.unit, matched) : 0;

      const existing = map.get(key) || {
        itemId: line.itemId || key,
        name: line.name || 'Unnamed Item',
        hsnCode: line.hsnSacCode || matched?.hsnSacCode || '-',
        unit: matched?.unit || line.unit || 'PCS',
        quantitySold: 0,
        taxableRevenue: 0,
        taxAmount: 0,
        grossSalesAmount: 0,
        totalCogs: 0,
        grossProfit: 0,
        marginPct: 0,
        currentStock: primaryStock,
      };

      const lineTax = (line.cgstAmount || 0) + (line.sgstAmount || 0) + (line.utgstAmount || 0) + (line.igstAmount || 0) + (line.cessAmount || 0);

      existing.quantitySold += multiplier * lineMetrics.primaryQty;
      existing.taxableRevenue += multiplier * line.taxableAmount;
      existing.taxAmount += multiplier * lineTax;
      existing.grossSalesAmount += multiplier * line.totalAmount;
      existing.totalCogs += multiplier * lineMetrics.lineCogs;

      map.set(key, existing);
    }
  }

  const result: ItemWiseSalesSummary[] = [];

  for (const item of map.values()) {
    item.quantitySold = Math.round(item.quantitySold * 100) / 100;
    item.taxableRevenue = Math.round(item.taxableRevenue * 100) / 100;
    item.taxAmount = Math.round(item.taxAmount * 100) / 100;
    item.grossSalesAmount = Math.round(item.grossSalesAmount * 100) / 100;
    item.totalCogs = Math.round(item.totalCogs * 100) / 100;

    item.grossProfit = Math.round((item.taxableRevenue - item.totalCogs) * 100) / 100;
    item.marginPct = item.taxableRevenue > 0
      ? Math.round(((item.grossProfit / item.taxableRevenue) * 100) * 100) / 100
      : 0;

    result.push(item);
  }

  // Sort descending by taxable revenue
  return result.sort((a, b) => b.taxableRevenue - a.taxableRevenue);
}

/**
 * Calculates full inventory stock valuation comparing purchase cost vs potential sale value.
 * Delegates to the canonical stock valuation helper so Inventory, Stock Valuation report,
 * and Reports Hub always report identical numbers.
 */
export function aggregateStockValuation(items: InventoryItem[]): StockValuationSummary {
  const canonical = computeCanonicalStockValuation(items);
  return {
    totalItems: canonical.totalItems,
    totalQuantity: canonical.totalQuantity,
    purchaseValuation: canonical.totalPurchaseValue,
    saleValuation: canonical.totalSaleValue,
    potentialGrossProfit: canonical.potentialGrossProfit,
    potentialMarginPct: canonical.potentialMarginPct,
    needRestockCount: canonical.needRestockCount,
    lowStockCount: canonical.lowStockCount,
    outOfStockCount: canonical.outOfStockCount,
    negativeStockCount: canonical.negativeStockCount,
  };
}

/**
 * Aggregates expenses across all 10 standard categories, computing share %, tax breakdown,
 * ITC claimable, and Cash vs Bank outflow bifurcation.
 */
export function aggregateExpenseCategories(expenses: Expense[]): ExpenseAggregationsResult {
  const catMap = new Map<string, { count: number; taxable: number; tax: number; total: number; itc: number }>();

  // Pre-seed all 10 standard categories so they are guaranteed present
  for (const cat of ALL_EXPENSE_CATEGORIES) {
    catMap.set(cat, { count: 0, taxable: 0, tax: 0, total: 0, itc: 0 });
  }

  let totalExpense = 0;
  let totalTaxable = 0;
  let totalTax = 0;
  let cashOutflow = 0;
  let bankOutflow = 0;
  let totalItc = 0;

  for (const exp of expenses) {
    const cat = exp.category || 'General Operational';
    const amount = Number(exp.amount) || 0;
    const taxable = Number(exp.taxableAmount || exp.amount) || 0;
    const tax = Number(exp.taxAmount) || 0;
    const itc = exp.itcEligible && tax > 0 ? tax : 0;

    totalExpense += amount;
    totalTaxable += taxable;
    totalTax += tax;
    totalItc += itc;

    if (exp.paymentMode === 'CASH') {
      cashOutflow += amount;
    } else {
      bankOutflow += amount;
    }

    const current = catMap.get(cat) || { count: 0, taxable: 0, tax: 0, total: 0, itc: 0 };
    current.count += 1;
    current.taxable += taxable;
    current.tax += tax;
    current.total += amount;
    current.itc += itc;
    catMap.set(cat, current);
  }

  totalExpense = Math.round(totalExpense * 100) / 100;
  totalTaxable = Math.round(totalTaxable * 100) / 100;
  totalTax = Math.round(totalTax * 100) / 100;
  cashOutflow = Math.round(cashOutflow * 100) / 100;
  bankOutflow = Math.round(bankOutflow * 100) / 100;
  totalItc = Math.round(totalItc * 100) / 100;

  const categories: ExpenseCategorySummary[] = [];

  for (const [catName, data] of catMap.entries()) {
    const percentageShare = totalExpense > 0
      ? Math.round(((data.total / totalExpense) * 100) * 100) / 100
      : 0;

    categories.push({
      category: catName,
      count: data.count,
      taxableAmount: Math.round(data.taxable * 100) / 100,
      taxAmount: Math.round(data.tax * 100) / 100,
      totalAmount: Math.round(data.total * 100) / 100,
      percentageShare,
      itcClaimable: Math.round(data.itc * 100) / 100,
    });
  }

  // Sort by total amount descending
  categories.sort((a, b) => b.totalAmount - a.totalAmount);

  return {
    categories,
    totalExpense,
    totalTaxable,
    totalTax,
    cashOutflow,
    bankOutflow,
    totalItc,
  };
}

/**
 * Computes official monthly/quarterly GSTR-3B tax liability, ITC reconciliation, and Net Cash payable.
 */
export function aggregateGstr3b(
  invoices: Invoice[],
  purchases: PurchaseBill[],
  expenses: Expense[]
): Gstr3bSummary {
  // 1. Outward Tax Supplies (Table 3.1)
  const regularSales = invoices.filter(
    (i) =>
      !i.isCancelled &&
      i.invoiceType !== 'CREDIT_NOTE' &&
      i.invoiceType !== 'DEBIT_NOTE' &&
      i.invoiceType !== 'ESTIMATE' &&
      i.invoiceType !== 'SALES_ORDER' &&
      i.invoiceType !== 'DELIVERY_CHALLAN'
  );
  const creditNotes = invoices.filter((i) => !i.isCancelled && i.invoiceType === 'CREDIT_NOTE');
  const debitNotes = invoices.filter((i) => !i.isCancelled && i.invoiceType === 'DEBIT_NOTE');

  const regTaxable = regularSales.reduce((s, i) => s + (i.totalTaxableAmount || 0), 0);
  const cnTaxable = creditNotes.reduce((s, i) => s + (i.totalTaxableAmount || 0), 0);
  const dnTaxable = debitNotes.reduce((s, i) => s + (i.totalTaxableAmount || 0), 0);
  const outwardTaxable = Math.max(0, Math.round((regTaxable + dnTaxable - cnTaxable) * 100) / 100);

  const regCgst = regularSales.reduce((s, i) => s + (i.totalCgst || 0), 0);
  const cnCgst = creditNotes.reduce((s, i) => s + (i.totalCgst || 0), 0);
  const dnCgst = debitNotes.reduce((s, i) => s + (i.totalCgst || 0), 0);
  const outwardCgst = Math.max(0, Math.round((regCgst + dnCgst - cnCgst) * 100) / 100);

  const regSgst = regularSales.reduce((s, i) => s + (i.totalSgst || i.totalUtgst || 0), 0);
  const cnSgst = creditNotes.reduce((s, i) => s + (i.totalSgst || i.totalUtgst || 0), 0);
  const dnSgst = debitNotes.reduce((s, i) => s + (i.totalSgst || i.totalUtgst || 0), 0);
  const outwardSgst = Math.max(0, Math.round((regSgst + dnSgst - cnSgst) * 100) / 100);

  const regIgst = regularSales.reduce((s, i) => s + (i.totalIgst || 0), 0);
  const cnIgst = creditNotes.reduce((s, i) => s + (i.totalIgst || 0), 0);
  const dnIgst = debitNotes.reduce((s, i) => s + (i.totalIgst || 0), 0);
  const outwardIgst = Math.max(0, Math.round((regIgst + dnIgst - cnIgst) * 100) / 100);

  const regCess = regularSales.reduce((s, i) => s + (i.totalCess || 0), 0);
  const cnCess = creditNotes.reduce((s, i) => s + (i.totalCess || 0), 0);
  const dnCess = debitNotes.reduce((s, i) => s + (i.totalCess || 0), 0);
  const outwardCess = Math.max(0, Math.round((regCess + dnCess - cnCess) * 100) / 100);

  const totalOutwardTax = Math.round((outwardCgst + outwardSgst + outwardIgst + outwardCess) * 100) / 100;

  // 2. Eligible ITC (Table 4)
  const eligiblePurchases = purchases.filter(
    (p) =>
      !p.isCancelled &&
      p.purchaseType !== 'PO' &&
      p.purchaseType !== 'CHALLAN' &&
      p.itcEligibility !== 'INELIGIBLE_17_5' &&
      p.itcEligibility !== 'INELIGIBLE_OTHERS'
  );
  const purchaseCgst = eligiblePurchases.reduce(
    (s, p) => s + ((p.purchaseType === 'RETURN' || p.noteType === 'D' ? -1 : 1) * (p.totalCgst || 0)),
    0
  );
  const purchaseSgst = eligiblePurchases.reduce(
    (s, p) => s + ((p.purchaseType === 'RETURN' || p.noteType === 'D' ? -1 : 1) * (p.totalSgst || p.totalUtgst || 0)),
    0
  );
  const purchaseIgst = eligiblePurchases.reduce(
    (s, p) => s + ((p.purchaseType === 'RETURN' || p.noteType === 'D' ? -1 : 1) * (p.totalIgst || 0)),
    0
  );
  const purchaseCess = eligiblePurchases.reduce(
    (s, p) => s + ((p.purchaseType === 'RETURN' || p.noteType === 'D' ? -1 : 1) * (p.totalCess || 0)),
    0
  );

  const eligibleExpenses = expenses.filter((e) => e.itcEligible && (e.taxAmount || 0) > 0);
  const expenseCgst = eligibleExpenses.reduce((s, e) => s + (e.cgstAmount || 0), 0);
  const expenseSgst = eligibleExpenses.reduce((s, e) => s + (e.sgstAmount || 0), 0);
  const expenseIgst = eligibleExpenses.reduce((s, e) => s + (e.igstAmount || 0), 0);

  const itcCgst = Math.round((purchaseCgst + expenseCgst) * 100) / 100;
  const itcSgst = Math.round((purchaseSgst + expenseSgst) * 100) / 100;
  const itcIgst = Math.round((purchaseIgst + expenseIgst) * 100) / 100;
  const itcCess = Math.round(purchaseCess * 100) / 100;
  const totalItc = Math.round((itcCgst + itcSgst + itcIgst + itcCess) * 100) / 100;

  // Ineligible ITC under section 17(5) and others
  const ineligible175 = purchases
    .filter((p) => !p.isCancelled && p.itcEligibility === 'INELIGIBLE_17_5')
    .reduce((s, p) => s + (p.totalTax || 0), 0);
  const ineligibleOthers = purchases
    .filter((p) => !p.isCancelled && p.itcEligibility === 'INELIGIBLE_OTHERS')
    .reduce((s, p) => s + (p.totalTax || 0), 0);

  // 3. Payment of Tax (Table 6.1 Net Cash Payable after ITC offset)
  const netCgstPayable = Math.max(0, Math.round((outwardCgst - itcCgst) * 100) / 100);
  const netSgstPayable = Math.max(0, Math.round((outwardSgst - itcSgst) * 100) / 100);
  const netIgstPayable = Math.max(0, Math.round((outwardIgst - itcIgst) * 100) / 100);
  const netCessPayable = Math.max(0, Math.round((outwardCess - itcCess) * 100) / 100);
  const netCashPayable = Math.round((netCgstPayable + netSgstPayable + netIgstPayable + netCessPayable) * 100) / 100;

  return {
    outwardTaxable,
    outwardCgst,
    outwardSgst,
    outwardIgst,
    outwardCess,
    totalOutwardTax,
    itcCgst,
    itcSgst,
    itcIgst,
    itcCess,
    totalItc,
    ineligibleItc175: Math.round(ineligible175 * 100) / 100,
    ineligibleItcOthers: Math.round(ineligibleOthers * 100) / 100,
    netCgstPayable,
    netSgstPayable,
    netIgstPayable,
    netCessPayable,
    netCashPayable,
  };
}

export interface TradingProfitAndStockSummary {
  grossProfit: number;
  grossMarginPct: number;
  netProfit: number;
  netMarginPct: number;
  totalSales: number;
  grossSales: number;
  salesBillCount: number;
  totalPurchases: number;
  purchasesBillCount: number;
  openingStockValue: number;
  openingStockQuantity: number;
  closingStockValue: number;
  closingStockQuantity: number;
  totalCogs: number;
  totalExpenses: number;
}

/**
 * Calculates comprehensive Trading Profit & Loss and Stock Valuation summary for the top performance card:
 * Gross Profit, Net Profit, Sales, Purchases, Opening Stock, and Closing Stock.
 */
export function computeTradingProfitAndStockSummary(
  invoices: Invoice[],
  purchases: PurchaseBill[],
  expenses: Expense[],
  items: InventoryItem[]
): TradingProfitAndStockSummary {
  // Items map for fast item lookups
  const itemsMap = new Map<string, InventoryItem>();
  for (const item of items) {
    itemsMap.set(item.id, item);
    if (item.name) itemsMap.set(item.name.toLowerCase(), item);
  }

  // 1. Sales & COGS calculation
  let totalSales = 0;
  let grossSales = 0;
  let totalCogs = 0;
  let validSalesCount = 0;

  // Track item quantities sold in this period
  const itemSoldQtyMap = new Map<string, number>();

  for (const inv of invoices) {
    if (inv.isCancelled) continue;
    if (inv.invoiceType === 'ESTIMATE' || inv.invoiceType === 'SALES_ORDER' || inv.invoiceType === 'DELIVERY_CHALLAN') {
      continue;
    }

    const isCreditNote = inv.invoiceType === 'CREDIT_NOTE';
    const multiplier = isCreditNote ? -1 : 1;

    const taxable = inv.totalTaxableAmount || (inv.grandTotal - (inv.totalTax || 0));
    totalSales += taxable * multiplier;
    grossSales += (inv.grandTotal || 0) * multiplier;

    if (!isCreditNote) {
      validSalesCount++;
    }

    const { cogs } = calculateBillProfit(inv, itemsMap);
    totalCogs += cogs * multiplier;

    // Track per-item sold quantity
    if (inv.items && Array.isArray(inv.items)) {
      for (const line of inv.items) {
        const id = line.itemId || line.name?.toLowerCase();
        if (id) {
          const matchedItem = (line.itemId ? itemsMap.get(line.itemId) : undefined) || (line.name ? itemsMap.get(line.name.toLowerCase()) : undefined);
          const baseQty = getLineBaseQuantity(line, matchedItem);
          const primaryQty = matchedItem ? convertQuantityFromBase(baseQty, matchedItem.unit, matchedItem) : (line.quantity || 0);
          const prev = itemSoldQtyMap.get(id) || 0;
          itemSoldQtyMap.set(id, prev + primaryQty * multiplier);
        }
      }
    }
  }

  // 2. Purchases calculation
  let totalPurchases = 0;
  let validPurchasesCount = 0;
  const itemPurchasedQtyMap = new Map<string, number>();

  for (const pur of purchases) {
    if (pur.isCancelled) continue;
    totalPurchases += pur.grandTotal || 0;
    validPurchasesCount++;

    if (pur.items && Array.isArray(pur.items)) {
      for (const line of pur.items) {
        const id = line.itemId || line.name?.toLowerCase();
        if (id) {
          const matchedItem = (line.itemId ? itemsMap.get(line.itemId) : undefined) || (line.name ? itemsMap.get(line.name.toLowerCase()) : undefined);
          const baseQty = getLineBaseQuantity(line, matchedItem);
          const primaryQty = matchedItem ? convertQuantityFromBase(baseQty, matchedItem.unit, matchedItem) : (line.quantity || 0);
          const prev = itemPurchasedQtyMap.get(id) || 0;
          itemPurchasedQtyMap.set(id, prev + primaryQty);
        }
      }
    }
  }

  // 3. Stock Valuations (Opening & Closing) — closing stock uses canonical helper
  const canonicalClosing = computeCanonicalStockValuation(items);
  const closingStockValue = canonicalClosing.totalPurchaseValue;
  const closingStockQuantity = canonicalClosing.totalQuantity;
  let openingStockValue = 0;
  let openingStockQuantity = 0;

  for (const item of items) {
    if (item.isDisabled || item.isActive === false) continue;

    const currentQty = Math.max(0, convertQuantityFromBase(item.currentStock || 0, item.unit, item));
    const purchaseCost = item.purchasePrice || 0;

    // Opening Stock = Current Stock + Sold in Period - Purchased in Period
    const sold = itemSoldQtyMap.get(item.id) || itemSoldQtyMap.get(item.name?.toLowerCase()) || 0;
    const purchased = itemPurchasedQtyMap.get(item.id) || itemPurchasedQtyMap.get(item.name?.toLowerCase()) || 0;
    const openingQty = Math.max(0, currentQty + sold - purchased);

    openingStockQuantity += openingQty;
    openingStockValue += openingQty * purchaseCost;
  }

  // 4. Operating Expenses
  const expSummary = aggregateExpenseCategories(expenses);
  const totalExpenses = expSummary.totalExpense;

  // Rounding and profit calculations
  totalSales = Math.round(totalSales * 100) / 100;
  grossSales = Math.round(grossSales * 100) / 100;
  totalPurchases = Math.round(totalPurchases * 100) / 100;
  totalCogs = Math.round(totalCogs * 100) / 100;
  openingStockValue = Math.round(openingStockValue * 100) / 100;
  openingStockQuantity = Math.round(openingStockQuantity * 100) / 100;

  const grossProfit = Math.round((totalSales - totalCogs) * 100) / 100;
  const grossMarginPct = totalSales > 0 ? Math.round(((grossProfit / totalSales) * 100) * 10) / 10 : 0;

  const netProfit = Math.round((grossProfit - totalExpenses) * 100) / 100;
  const netMarginPct = totalSales > 0 ? Math.round(((netProfit / totalSales) * 100) * 10) / 10 : 0;

  return {
    grossProfit,
    grossMarginPct,
    netProfit,
    netMarginPct,
    totalSales,
    grossSales,
    salesBillCount: validSalesCount,
    totalPurchases,
    purchasesBillCount: validPurchasesCount,
    openingStockValue,
    openingStockQuantity,
    closingStockValue,
    closingStockQuantity,
    totalCogs,
    totalExpenses,
  };
}

export type PerformanceGranularity = 'MONTH' | 'WEEK' | 'DAY';

export interface PerformanceIntervalPoint {
  label: string;
  fullDate?: string;
  sales: number;
  purchases: number;
  grossProfit: number;
  netProfit: number;
  closingStock: number;
  openingStock: number;
}

export interface PerformanceTimeSeriesResult {
  granularity: PerformanceGranularity;
  granularityLabel: string;
  points: PerformanceIntervalPoint[];
}

const MONTH_NAMES_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Computes time-series intervals for the Business Performance graph:
 * - 'MONTH': If date filter is set to year (THIS_FY, ALL_TIME) or custom range >= 180 days (half-year)
 * - 'WEEK': If date range exceeds a month (> 31 days, e.g. THIS_QUARTER)
 * - 'DAY': For the rest (<= 31 days, e.g. THIS_MONTH, TODAY, YESTERDAY, custom <= 31 days)
 */
export function computePerformanceTimeSeries(
  invoices: Invoice[],
  purchases: PurchaseBill[],
  expenses: Expense[],
  items: InventoryItem[],
  datePreset: DatePreset,
  customStart?: string,
  customEnd?: string
): PerformanceTimeSeriesResult {
  const bounds = getDateFilterBounds(datePreset, customStart, customEnd);
  const startStr = bounds.start;
  const endStr = bounds.end;

  const dStart = new Date(`${startStr}T00:00:00Z`);
  const dEnd = new Date(`${endStr}T00:00:00Z`);
  const diffDays = Math.max(1, Math.round((dEnd.getTime() - dStart.getTime()) / (1000 * 60 * 60 * 24)) + 1);

  let granularity: PerformanceGranularity = 'DAY';
  let granularityLabel = 'Daily Breakdown';

  if (datePreset === 'THIS_FY' || datePreset === 'ALL_TIME' || diffDays >= 180) {
    granularity = 'MONTH';
    granularityLabel = 'Monthly Breakdown';
  } else if (diffDays > 31 || datePreset === 'THIS_QUARTER') {
    granularity = 'WEEK';
    granularityLabel = 'Weekly Breakdown';
  } else {
    granularity = 'DAY';
    granularityLabel = diffDays === 1 ? 'Intraday Breakdown' : 'Daily Breakdown';
  }

  // Pre-build items map for COGS computation
  const itemsMap = new Map<string, InventoryItem>();
  let baseStockValue = 0;
  for (const item of items) {
    if (item.isDisabled) continue;
    itemsMap.set(item.id, item);
    if (item.name) itemsMap.set(item.name.toLowerCase(), item);
    baseStockValue += convertQuantityFromBase(item.currentStock || 0, item.unit, item) * (item.purchasePrice || 0);
  }

  // Generate bucket intervals based on granularity
  const buckets: { start: string; end: string; label: string }[] = [];

  if (granularity === 'MONTH') {
    const [sY, sM] = startStr.split('-').map(Number);
    const [eY, eM] = endStr.split('-').map(Number);

    let curY = sY;
    let curM = sM;

    while (curY < eY || (curY === eY && curM <= eM)) {
      const lastDayOfMonth = new Date(curY, curM, 0).getDate();
      const padM = String(curM).padStart(2, '0');
      const mStart = `${curY}-${padM}-01`;
      const mEnd = `${curY}-${padM}-${String(lastDayOfMonth).padStart(2, '0')}`;

      const effectiveStart = mStart < startStr ? startStr : mStart;
      const effectiveEnd = mEnd > endStr ? endStr : mEnd;

      const label = sY !== eY ? `${MONTH_NAMES_SHORT[curM - 1]} '${String(curY).slice(2)}` : MONTH_NAMES_SHORT[curM - 1];

      buckets.push({
        start: effectiveStart,
        end: effectiveEnd,
        label,
      });

      curM++;
      if (curM > 12) {
        curM = 1;
        curY++;
      }
    }
  } else if (granularity === 'WEEK') {
    const cur = new Date(dStart);
    while (cur <= dEnd) {
      const wStartStr = cur.toISOString().split('T')[0];
      const nextCur = new Date(cur);
      nextCur.setUTCDate(cur.getUTCDate() + 6);

      const wEnd = nextCur > dEnd ? new Date(dEnd) : nextCur;
      const wEndStr = wEnd.toISOString().split('T')[0];

      const dNum = cur.getUTCDate();
      const mName = MONTH_NAMES_SHORT[cur.getUTCMonth()];
      const label = `${dNum} ${mName}`;

      buckets.push({
        start: wStartStr,
        end: wEndStr,
        label,
      });

      cur.setUTCDate(cur.getUTCDate() + 7);
    }
  } else {
    // Granularity === 'DAY'
    if (startStr === endStr) {
      // Single-day view: 2 checkpoints (start of day baseline to end of day closing)
      const summary = computeTradingProfitAndStockSummary(invoices, purchases, expenses, items);
      return {
        granularity,
        granularityLabel,
        points: [
          {
            label: 'Start (₹0)',
            sales: 0,
            purchases: 0,
            grossProfit: 0,
            netProfit: 0,
            closingStock: summary.openingStockValue,
            openingStock: summary.openingStockValue,
          },
          {
            label: 'Closing',
            sales: summary.totalSales,
            purchases: summary.totalPurchases,
            grossProfit: summary.grossProfit,
            netProfit: summary.netProfit,
            closingStock: summary.closingStockValue,
            openingStock: summary.openingStockValue,
          },
        ],
      };
    }

    const cur = new Date(dStart);
    while (cur <= dEnd) {
      const dayStr = cur.toISOString().split('T')[0];
      const dNum = cur.getUTCDate();
      const mName = MONTH_NAMES_SHORT[cur.getUTCMonth()];
      const label = diffDays <= 14 ? `${dNum} ${mName}` : `${dNum}`;

      buckets.push({
        start: dayStr,
        end: dayStr,
        label,
      });

      cur.setUTCDate(cur.getUTCDate() + 1);
    }
  }

  // Aggregate metrics for each bucket
  let runningStock = baseStockValue;
  const points: PerformanceIntervalPoint[] = buckets.map((b) => {
    const bInvoices = invoices.filter((i) => i.date >= b.start && i.date <= b.end && !i.isCancelled);
    const bPurchases = purchases.filter((p) => p.date >= b.start && p.date <= b.end && !p.isCancelled);
    const bExpenses = expenses.filter((e) => e.date >= b.start && e.date <= b.end);

    let sales = 0;
    let cogs = 0;
    for (const inv of bInvoices) {
      if (inv.invoiceType === 'ESTIMATE' || inv.invoiceType === 'SALES_ORDER' || inv.invoiceType === 'DELIVERY_CHALLAN') continue;
      const mult = inv.invoiceType === 'CREDIT_NOTE' ? -1 : 1;
      const total = inv.grandTotal ?? 0;
      sales += total * mult;

      for (const it of inv.items || []) {
        const itemMaster = itemsMap.get(it.itemId) || itemsMap.get((it.name || '').toLowerCase());
        const unitCost = itemMaster?.purchasePrice ?? (it.unitPrice * 0.7);
        const baseQty = getLineBaseQuantity(it, itemMaster);
        const primaryQty = itemMaster ? convertQuantityFromBase(baseQty, itemMaster.unit, itemMaster) : (it.quantity || 0);
        cogs += primaryQty * unitCost * mult;
      }
    }

    let purchasesTotal = 0;
    for (const pur of bPurchases) {
      const total = pur.grandTotal ?? pur.totalGrossAmount ?? 0;
      purchasesTotal += total;
    }

    let expensesTotal = 0;
    for (const exp of bExpenses) {
      expensesTotal += exp.amount || 0;
    }

    sales = Math.round(sales * 100) / 100;
    purchasesTotal = Math.round(purchasesTotal * 100) / 100;
    cogs = Math.round(cogs * 100) / 100;
    expensesTotal = Math.round(expensesTotal * 100) / 100;

    const grossProfit = Math.round((sales - cogs) * 100) / 100;
    const netProfit = Math.round((grossProfit - expensesTotal) * 100) / 100;

    // Track stock variation
    runningStock = runningStock + purchasesTotal - cogs;

    return {
      label: b.label,
      fullDate: b.start,
      sales,
      purchases: purchasesTotal,
      grossProfit,
      netProfit,
      closingStock: Math.round(runningStock * 100) / 100,
      openingStock: baseStockValue,
    };
  });

  return {
    granularity,
    granularityLabel,
    points,
  };
}

