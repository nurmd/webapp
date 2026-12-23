import { formatINR } from '../utils/formatters.ts';

/**
 * Formats a monetary amount for ESC/POS thermal printers using ASCII "Rs."
 * instead of the Unicode rupee symbol (₹), which is missing from standard
 * ESC/POS code pages. Preserves Indian comma grouping.
 */
export function formatThermalCurrency(amount: number, includeSymbol = true): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const isNegative = safeAmount < 0;
  const formattedAbs = formatINR(Math.abs(safeAmount), false);
  if (!includeSymbol) {
    return isNegative ? `-${formattedAbs}` : formattedAbs;
  }
  return isNegative ? `-Rs. ${formattedAbs}` : `Rs. ${formattedAbs}`;
}

/**
 * Replaces known typography characters unsupported by thermal printer code pages
 * with safe ASCII equivalents while preserving general non-ASCII text (e.g. Hindi).
 */
export function sanitizeThermalText(text: string): string {
  if (!text) return '';
  return text
    .replace(/\u20B9/g, 'Rs.')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"');
}
