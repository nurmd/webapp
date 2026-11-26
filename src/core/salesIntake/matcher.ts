import type { InventoryItem } from '../../models/item.ts';
import { isItemActive } from '../../models/item.ts';
import { round2 } from '../gst/pricing.ts';
import type {
  MatchedNotebookRow,
  NotebookMatchCandidate,
  NotebookMatchStatus,
  NotebookRowFlag,
  RawNotebookRow,
} from './types.ts';

function normalizeText(value: string): string {
  return String(value || '')
    .toLowerCase()
    .replace(/["']/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value: string): string[] {
  return normalizeText(value)
    .split(' ')
    .filter((t) => t.length > 0);
}

/**
 * Extracts normalized size/variant tokens (e.g., "1l", "500", "500ml", "3", "5kg").
 */
function extractSizeTokens(value: string): string[] {
  const norm = normalizeText(value);
  const matches = norm.match(/\b\d+(?:ml|l|ltr|kg|g|gm|mm|cm|m)?\b/g);
  return matches ? Array.from(new Set(matches)) : [];
}

function sizeTokenMatches(a: string, b: string): boolean {
  if (a === b) return true;
  // Treat "500" as matching "500ml" or "500g", and "1l" as matching "1ltr"
  const numA = a.replace(/[a-z]+$/i, '');
  const numB = b.replace(/[a-z]+$/i, '');
  if (!numA || numA !== numB) return false;
  if (a === numA || b === numB) return true;
  const unitA = a.slice(numA.length);
  const unitB = b.slice(numB.length);
  const lGroup = new Set(['l', 'ltr']);
  if (lGroup.has(unitA) && lGroup.has(unitB)) return true;
  return false;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = Math.min(prev, dp[j - 1], dp[j]) + 1;
      }
      prev = temp;
    }
  }
  return dp[b.length];
}

function scoreCatalogItem(
  queryText: string,
  sizeVariant: string | undefined,
  item: InventoryItem
): { score: number; reason: string } {
  const itemFull = [item.name, item.category, item.sku, item.barcode, item.hsnSacCode]
    .filter(Boolean)
    .join(' ');

  const normQuery = normalizeText(queryText);
  const normName = normalizeText(item.name);

  if (!normQuery || !normName) return { score: 0, reason: 'Empty query' };
  if (normQuery === normName) return { score: 1, reason: 'Exact name match' };

  const qTokens = tokenize(queryText);
  const iTokens = tokenize(itemFull);
  const iNameTokens = tokenize(item.name);

  if (qTokens.length === 0 || iTokens.length === 0) return { score: 0, reason: 'No tokens' };

  let matchedWeight = 0;
  for (const qt of qTokens) {
    if (iNameTokens.includes(qt)) {
      matchedWeight += 1;
    } else if (iTokens.includes(qt)) {
      matchedWeight += 0.85;
    } else if (
      qt.length >= 3 &&
      iNameTokens.some((it) => it.length >= 3 && (it.includes(qt) || qt.includes(it)))
    ) {
      matchedWeight += 0.7;
    } else if (
      qt.length >= 4 &&
      iNameTokens.some((it) => it.length >= 4 && levenshtein(qt, it) <= 1)
    ) {
      matchedWeight += 0.6;
    }
  }

  let baseScore = matchedWeight / Math.max(qTokens.length, 1);

  // Size/variant boost or penalty when both query and item specify sizes
  const qSizes = extractSizeTokens(sizeVariant ? `${queryText} ${sizeVariant}` : queryText);
  const iSizes = extractSizeTokens(item.name);
  if (qSizes.length > 0 && iSizes.length > 0) {
    const anySizeMatch = qSizes.some((qs) => iSizes.some((is) => sizeTokenMatches(qs, is)));
    if (anySizeMatch) {
      baseScore = Math.min(1, baseScore + 0.15);
    } else {
      baseScore = Math.max(0, baseScore - 0.25);
    }
  } else if (qSizes.length === 0 && iSizes.length > 0) {
    // Query didn't specify a size (e.g. "Thinner") while catalog has sized variants ("Thinner 1L")
    baseScore = Math.max(0, baseScore - 0.05);
  }

  // Slight preference for tighter name length match
  const precision = matchedWeight / Math.max(iNameTokens.length, 1);
  const combined = Number((baseScore * 0.78 + Math.min(1, precision) * 0.22).toFixed(3));

  return {
    score: Math.min(1, combined),
    reason: combined >= 0.75 ? 'Token & variant match' : 'Partial token match',
  };
}

/**
 * Matches a single raw notebook row against the active inventory catalog.
 * - Catalog wins for GST / HSN / unit.
 * - Notebook rate wins for pricing (handled by caller).
 * - Low-confidence or ambiguous rows stay in review with candidates.
 */
export function matchNotebookItem(
  catalog: InventoryItem[],
  row: Pick<RawNotebookRow, 'itemText' | 'sizeVariant' | 'ambiguous'>
): {
  matchStatus: NotebookMatchStatus;
  matchedItem?: InventoryItem;
  score: number;
  candidates: NotebookMatchCandidate[];
} {
  const active = catalog.filter(isItemActive);
  if (!row.itemText.trim() || active.length === 0) {
    return { matchStatus: 'UNMATCHED', score: 0, candidates: [] };
  }

  const scored: NotebookMatchCandidate[] = active
    .map((item) => {
      const { score, reason } = scoreCatalogItem(row.itemText, row.sizeVariant, item);
      return { item, score, reason };
    })
    .filter((c) => c.score >= 0.25)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  if (scored.length === 0) {
    return { matchStatus: 'UNMATCHED', score: 0, candidates: [] };
  }

  const top = scored[0];
  const second = scored[1];

  // If explicitly flagged ambiguous by parser/OCR, or score is below threshold, or two candidates are tied closely
  if (row.ambiguous && top.score < 0.92) {
    return {
      matchStatus: top.score >= 0.5 ? 'AMBIGUOUS' : 'UNMATCHED',
      score: top.score,
      candidates: scored,
    };
  }

  if (top.score >= 0.72) {
    if (second && top.score - second.score < 0.06 && second.score >= 0.7) {
      return {
        matchStatus: 'AMBIGUOUS',
        score: top.score,
        candidates: scored,
      };
    }
    return {
      matchStatus: 'MATCHED',
      matchedItem: top.item,
      score: top.score,
      candidates: scored,
    };
  }

  if (top.score >= 0.5) {
    return {
      matchStatus: 'AMBIGUOUS',
      score: top.score,
      candidates: scored,
    };
  }

  return {
    matchStatus: 'UNMATCHED',
    score: top.score,
    candidates: scored,
  };
}

/**
 * Matches all rows in an extracted notebook page against the catalog and builds
 * review-ready rows with computed line totals and validation flags.
 */
export function matchNotebookRows(
  rows: RawNotebookRow[],
  catalog: InventoryItem[]
): MatchedNotebookRow[] {
  const seenItemIds = new Map<string, number>();

  return rows.map((raw, idx) => {
    const qty = raw.quantity !== null && Number.isFinite(raw.quantity) ? raw.quantity : 0;
    const rate = raw.rate !== null && Number.isFinite(raw.rate) ? raw.rate : 0;
    const match = matchNotebookItem(catalog, raw);

    const flags: NotebookRowFlag[] = [];

    if (raw.possibleCorrection) {
      flags.push({
        code: 'POSSIBLE_CORRECTION',
        severity: 'WARNING',
        message: `Possible correction near rate ₹${rate}: "${raw.possibleCorrection}" (not auto-applied).`,
        note: raw.possibleCorrection,
      });
    }

    if (raw.ambiguous) {
      flags.push({
        code: 'AMBIGUOUS_TEXT',
        severity: 'WARNING',
        message: `Uncertain/ambiguous handwriting for "${raw.itemText}" — please verify.`,
      });
    }

    if (qty <= 0) {
      flags.push({
        code: 'INVALID_QTY',
        severity: 'ERROR',
        message: 'Quantity must be greater than 0.',
      });
    }

    if (rate <= 0) {
      flags.push({
        code: 'INVALID_RATE',
        severity: 'ERROR',
        message: 'Rate must be greater than 0.',
      });
    }

    if (match.matchStatus !== 'MATCHED' || !match.matchedItem) {
      flags.push({
        code: 'UNMATCHED_ITEM',
        severity: 'WARNING',
        message:
          match.matchStatus === 'AMBIGUOUS'
            ? `Multiple or uncertain catalog matches for "${raw.itemText}" — pick item manually.`
            : `No catalog match found for "${raw.itemText}" — pick item manually.`,
      });
    } else {
      const prevLine = seenItemIds.get(match.matchedItem.id);
      if (prevLine !== undefined) {
        flags.push({
          code: 'DUPLICATE_ROW',
          severity: 'INFO',
          message: `Duplicate item "${match.matchedItem.name}" (also on row #${prevLine}).`,
        });
      } else {
        seenItemIds.set(match.matchedItem.id, raw.lineNumber);
      }
    }

    // Catalog wins for GST/HSN/unit when matched; notebook rate wins for pricing.
    const matchedItem = match.matchedItem;
    const unit = matchedItem ? matchedItem.unit : raw.unit || 'PCS';

    return {
      id: `nb_row_${idx + 1}_${Math.random().toString(36).slice(2, 6)}`,
      lineNumber: raw.lineNumber,
      rawText: raw.rawText,
      quantity: qty,
      unit,
      notebookUnit: raw.unit,
      itemText: raw.itemText,
      sizeVariant: raw.sizeVariant,
      rate,
      lineTotal: round2(qty * rate),
      matchedItem,
      matchStatus: match.matchStatus,
      matchScore: match.score,
      candidates: match.candidates,
      gstRate: matchedItem ? matchedItem.gstRate : 0,
      hsnSacCode: matchedItem ? matchedItem.hsnSacCode || '' : '',
      catalogUnit: matchedItem ? matchedItem.unit : undefined,
      customerName: raw.customerName,
      notes: raw.notes,
      flags,
    };
  });
}
