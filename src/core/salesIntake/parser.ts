import type {
  NotebookPageExtraction,
  NotebookRowFlag,
  RawNotebookRow,
} from './types.ts';

const UNIT_ALIASES: Record<string, string> = {
  PC: 'PCS',
  PCS: 'PCS',
  PIECE: 'PCS',
  PIECES: 'PCS',
  P: 'PCS',
  NO: 'NOS',
  NOS: 'NOS',
  NUMBER: 'NOS',
  NUMBERS: 'NOS',
  KG: 'KGS',
  KGS: 'KGS',
  KILO: 'KGS',
  KILOS: 'KGS',
  GM: 'GMS',
  GMS: 'GMS',
  G: 'GMS',
  GRAM: 'GMS',
  GRAMS: 'GMS',
  L: 'LTR',
  LT: 'LTR',
  LTR: 'LTR',
  LTRS: 'LTR',
  LITRE: 'LTR',
  LITRES: 'LTR',
  LITER: 'LTR',
  LITERS: 'LTR',
  ML: 'ML',
  MLS: 'ML',
  M: 'MTR',
  MTR: 'MTR',
  MTRS: 'MTR',
  BOX: 'BOX',
  BOXES: 'BOX',
  PKT: 'PKT',
  PACK: 'PKT',
  PACKET: 'PKT',
  PACKETS: 'PKT',
  SET: 'SET',
  SETS: 'SET',
  BAG: 'BAG',
  BAGS: 'BAG',
  TIN: 'NOS',
  CAN: 'NOS',
  ROLL: 'NOS',
};

export function normalizeNotebookUnit(raw?: string): string | undefined {
  if (!raw) return undefined;
  const key = String(raw).trim().toUpperCase().replace(/\./g, '');
  if (!key) return undefined;
  return UNIT_ALIASES[key] || key;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/**
 * Parses handwritten Indian dates (DD/MM/YY, DD/MM/YYYY, DD-MM-YY, YYYY-MM-DD).
 * Example: "5/11/26" -> "2026-11-05".
 */
export function parseNotebookDate(raw?: string): {
  isoDate?: string;
  valid: boolean;
  rawText?: string;
  issue?: NotebookRowFlag;
} {
  const cleaned = String(raw || '')
    .replace(/^(?:date|dt)\s*[:\-]?\s*/i, '')
    .trim();

  if (!cleaned) {
    return {
      valid: false,
      rawText: raw,
      issue: {
        code: 'DATE_PARSE_ISSUE',
        severity: 'WARNING',
        message: 'No date found on notebook page — please verify invoice date.',
      },
    };
  }

  const isoMatch = cleaned.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (isValidCalendarDate(year, month, day)) {
      return {
        isoDate: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
        valid: true,
        rawText: cleaned,
      };
    }
  }

  const dmyMatch = cleaned.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    let year = Number(dmyMatch[3]);
    if (year < 100) {
      year += year >= 70 ? 1900 : 2000;
    }
    if (isValidCalendarDate(year, month, day)) {
      return {
        isoDate: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
        valid: true,
        rawText: cleaned,
      };
    }
  }

  return {
    valid: false,
    rawText: cleaned,
    issue: {
      code: 'DATE_PARSE_ISSUE',
      severity: 'WARNING',
      message: `Could not parse notebook date "${cleaned}" — please select a valid date.`,
    },
  };
}

/**
 * Parses quantity + optional unit from tokens like "1pc", "1/2", "5kg", "1 1/2 kg", "2.5 ltr".
 */
export function parseNotebookQuantityAndUnit(token: string): {
  quantity: number | null;
  unit?: string;
} {
  const s = String(token || '').trim();
  if (!s) return { quantity: null };

  // Mixed fraction e.g. "1 1/2 kg" or "1 1/2"
  const mixedMatch = s.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)\s*([a-zA-Z.]*)$/);
  if (mixedMatch) {
    const whole = Number(mixedMatch[1]);
    const num = Number(mixedMatch[2]);
    const den = Number(mixedMatch[3]);
    if (den > 0) {
      return {
        quantity: Number((whole + num / den).toFixed(4)),
        unit: normalizeNotebookUnit(mixedMatch[4]),
      };
    }
  }

  // Simple fraction e.g. "1/2", "1/2 pc", "3/4kg"
  const fracMatch = s.match(/^(\d+)\s*\/\s*(\d+)\s*([a-zA-Z.]*)$/);
  if (fracMatch) {
    const num = Number(fracMatch[1]);
    const den = Number(fracMatch[2]);
    if (den > 0) {
      return {
        quantity: Number((num / den).toFixed(4)),
        unit: normalizeNotebookUnit(fracMatch[3]),
      };
    }
  }

  // Decimal or integer with optional unit e.g. "1pc", "5kg", "2.5 ltr", "10"
  const numMatch = s.match(/^(\d+(?:\.\d+)?)\s*([a-zA-Z.]*)$/);
  if (numMatch) {
    const qty = Number(numMatch[1]);
    return {
      quantity: Number.isFinite(qty) ? qty : null,
      unit: normalizeNotebookUnit(numMatch[2]),
    };
  }

  return { quantity: null };
}

function extractSizeVariant(description: string): string | undefined {
  const sizeMatch = description.match(
    /\b(\d+(?:\.\d+)?\s*(?:ml|l|ltr|kg|g|gm|gms|mm|cm|m|inch|in|"|')|\b(?:500|250|200|100)\b)\b/i
  );
  if (sizeMatch) {
    return sizeMatch[1].replace(/\s+/g, '').trim();
  }
  const quoteSize = description.match(/\b(\d+(?:\.\d+)?["'])/);
  if (quoteSize) return quoteSize[1];
  return undefined;
}

function parseRateValue(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const cleaned = String(raw).replace(/[₹,\s]|(?:rs|inr)\.?/gi, '').trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parses a single handwritten notebook row.
 * Supports formats like:
 * - `1pc - Thinner 1L — 80`
 * - `1pc - Wood primer 1L — 270  (a small underlined 20 appears near 270; treat as possible correction and flag)`
 * - `1/2 - Sand paper — 25  (half piece)`
 */
export function parseNotebookRowText(line: string, lineNumber: number): RawNotebookRow | null {
  const rawText = String(line || '').trim();
  if (!rawText) return null;

  // Strip optional leading bullet/number e.g. "1. " or "10) "
  let body = rawText.replace(/^\d{1,3}[.)]\s+/, '').trim();

  // Extract trailing parenthetical note if present
  let noteText = '';
  const parenMatch = body.match(/\(([^)]+)\)\s*$/);
  if (parenMatch) {
    noteText = parenMatch[1].trim();
    body = body.slice(0, parenMatch.index).trim();
  }

  let possibleCorrection: string | undefined;
  let ambiguous = false;

  if (noteText) {
    if (/correction|underlined|overwrite|strike|crossed|changed/i.test(noteText)) {
      possibleCorrection = noteText;
    }
    if (/ambiguous|unclear|uncertain|spelling|likely|guess|\?/i.test(noteText)) {
      ambiguous = true;
    }
  }

  // Split rate from the right using em-dash / en-dash / spaced hyphen / @ / =
  let itemAndQtyPart = body;
  let rate: number | null = null;

  const rateSeparatorMatch = body.match(/^(.*?)\s*(?:—|–|@|=|\s+-\s+)\s*(?:₹|rs\.?\s*)?(\d+(?:\.\d+)?)\s*$/i);
  if (rateSeparatorMatch) {
    itemAndQtyPart = rateSeparatorMatch[1].trim();
    rate = parseRateValue(rateSeparatorMatch[2]);
  } else {
    // Fallback: trailing number after whitespace if no dash separator
    const trailingRate = body.match(/^(.*?)\s+(?:₹|rs\.?\s*)?(\d+(?:\.\d+)?)\s*$/i);
    if (trailingRate && trailingRate[1].trim().length > 0) {
      itemAndQtyPart = trailingRate[1].trim();
      rate = parseRateValue(trailingRate[2]);
    }
  }

  // Split qty/unit from item description on the first dash
  let quantity: number | null = null;
  let unit: string | undefined;
  let qtyText: string | undefined;
  let itemText = itemAndQtyPart;

  const qtySplitMatch = itemAndQtyPart.match(/^([^-–—]+?)\s*[-–—]\s*(.+)$/);
  if (qtySplitMatch) {
    qtyText = qtySplitMatch[1].trim();
    const parsedQty = parseNotebookQuantityAndUnit(qtyText);
    if (parsedQty.quantity !== null) {
      quantity = parsedQty.quantity;
      unit = parsedQty.unit;
      itemText = qtySplitMatch[2].trim();
    }
  } else {
    // Try leading qty token without dash e.g. "1pc Thinner 1L"
    const leadingQty = itemAndQtyPart.match(/^(\d+(?:\s+\d+\/\d+|\/\d+|\.\d+)?\s*[a-zA-Z.]*)\s+(.+)$/);
    if (leadingQty) {
      const parsedQty = parseNotebookQuantityAndUnit(leadingQty[1]);
      if (parsedQty.quantity !== null) {
        qtyText = leadingQty[1].trim();
        quantity = parsedQty.quantity;
        unit = parsedQty.unit;
        itemText = leadingQty[2].trim();
      }
    }
  }

  if (itemText.includes('?')) {
    ambiguous = true;
  }

  const sizeVariant = extractSizeVariant(itemText);

  return {
    lineNumber,
    rawText,
    qtyText,
    quantity,
    unit,
    itemText,
    sizeVariant,
    rate,
    possibleCorrection,
    ambiguous,
    notes: noteText || undefined,
  };
}

/**
 * Parses a full transcribed notebook page into date + rows.
 */
export function parseNotebookPageText(
  text: string,
  sourceName = 'Notebook Page'
): NotebookPageExtraction {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let rawDateText: string | undefined;
  let customerName: string | undefined;
  const rowLines: string[] = [];

  for (const line of lines) {
    // Check for explicit customer header e.g. "Customer: Sharma Hardware"
    const custMatch = line.match(/^(?:customer|party|name)\s*[:\-]\s*(.+)$/i);
    if (custMatch && !rawDateText && rowLines.length === 0) {
      customerName = custMatch[1].trim();
      continue;
    }

    // Check if the first non-row line is a date header
    if (!rawDateText && rowLines.length === 0) {
      const dateCandidate = line.replace(/^(?:date|dt)\s*[:\-]?\s*/i, '').trim();
      if (/^\d{1,4}[./-]\d{1,2}[./-]\d{2,4}$/.test(dateCandidate)) {
        rawDateText = dateCandidate;
        continue;
      }
    }

    rowLines.push(line);
  }

  const dateResult = parseNotebookDate(rawDateText);
  const pageFlags: NotebookRowFlag[] = [];
  if (dateResult.issue) {
    pageFlags.push(dateResult.issue);
  }

  const rows: RawNotebookRow[] = [];
  rowLines.forEach((line, idx) => {
    const parsed = parseNotebookRowText(line, idx + 1);
    if (parsed) {
      if (customerName && !parsed.customerName) {
        parsed.customerName = customerName;
      }
      rows.push(parsed);
    }
  });

  return {
    id: `nb_page_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    sourceName,
    rawDateText,
    invoiceDate: dateResult.isoDate,
    dateValid: dateResult.valid,
    customerName,
    rows,
    pageFlags,
  };
}

/**
 * Normalises structured JSON returned by the sales vision proxy.
 * Preserves rawText and never auto-applies corrections.
 */
export function normalizeNotebookExtraction(
  payload: unknown,
  sourceName = 'Notebook Photo'
): NotebookPageExtraction {
  const obj =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};

  const rawDateText = typeof obj.date === 'string' ? obj.date.trim() : typeof obj.rawDateText === 'string' ? obj.rawDateText.trim() : undefined;
  const dateResult = parseNotebookDate(rawDateText);
  const pageFlags: NotebookRowFlag[] = [];
  if (dateResult.issue) {
    pageFlags.push(dateResult.issue);
  }

  const customerName =
    typeof obj.customerName === 'string' && obj.customerName.trim()
      ? obj.customerName.trim()
      : undefined;

  const rawRows = Array.isArray(obj.rows) ? obj.rows : [];
  const rows: RawNotebookRow[] = rawRows.map((entry, idx) => {
    const r =
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? (entry as Record<string, unknown>)
        : {};

    const rawText = String(r.rawText || r.raw || r.text || '').trim();
    const qtyRaw = r.quantity ?? r.qty;
    let quantity: number | null = null;
    let unit = normalizeNotebookUnit(typeof r.unit === 'string' ? r.unit : undefined);

    if (typeof qtyRaw === 'number' && Number.isFinite(qtyRaw)) {
      quantity = qtyRaw;
    } else if (typeof qtyRaw === 'string') {
      const parsed = parseNotebookQuantityAndUnit(qtyRaw);
      quantity = parsed.quantity;
      if (!unit && parsed.unit) unit = parsed.unit;
    }

    const itemText = String(r.itemText || r.item || r.description || '').trim();
    const sizeVariant =
      typeof r.sizeVariant === 'string' && r.sizeVariant.trim()
        ? r.sizeVariant.trim()
        : extractSizeVariant(itemText);

    const rate = parseRateValue(r.rate ?? r.unitPrice ?? r.price);
    const possibleCorrection =
      typeof r.possibleCorrection === 'string' && r.possibleCorrection.trim()
        ? r.possibleCorrection.trim()
        : undefined;
    const ambiguous = Boolean(r.ambiguous) || Boolean(r.uncertain);

    const rowCustomer =
      typeof r.customerName === 'string' && r.customerName.trim()
        ? r.customerName.trim()
        : customerName;

    return {
      lineNumber: typeof r.lineNumber === 'number' ? r.lineNumber : idx + 1,
      rawText: rawText || `${qtyRaw ?? ''}${unit ?? ''} - ${itemText} — ${rate ?? ''}`.trim(),
      qtyText: typeof qtyRaw === 'string' ? qtyRaw : undefined,
      quantity,
      unit,
      itemText,
      sizeVariant,
      rate,
      possibleCorrection,
      ambiguous,
      customerName: rowCustomer,
      notes: typeof r.notes === 'string' && r.notes.trim() ? r.notes.trim() : undefined,
    };
  });

  return {
    id: `nb_page_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    sourceName,
    rawDateText,
    invoiceDate: dateResult.isoDate,
    dateValid: dateResult.valid,
    customerName,
    rows,
    pageFlags,
  };
}
