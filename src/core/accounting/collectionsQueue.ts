import { Invoice } from '../../models/invoice.ts';
import { Party } from '../../models/party.ts';
import { AgingBucket, getAgingBucket, getOverdueDays } from './aging.ts';
import { formatINR } from '../utils/formatters.ts';
import { round2 } from '../gst/pricing.ts';
import { isSystemParty, SYSTEM_WALK_IN_PARTY_ID } from '../utils/systemParties.ts';

export interface CollectionsBill {
  documentId: string;
  documentNumber: string;
  date: string;
  dueDate?: string;
  balanceDue: number;
  overdueDays: number;
}

export interface CollectionsEntry {
  partyId: string;
  partyName: string;
  phone?: string;
  totalDue: number;
  billCount: number;
  oldestOverdueDays: number;
  bucket: AgingBucket;
  bills: CollectionsBill[];
}

export interface CollectionsQueueSummary {
  partyCount: number;
  totalDue: number;
  overduePartyCount: number;
  buckets: Record<AgingBucket, number>;
}

const EXCLUDED_INVOICE_TYPES = new Set([
  'CREDIT_NOTE',
  'ESTIMATE',
  'SALES_ORDER',
  'DELIVERY_CHALLAN',
]);

/**
 * Builds the overdue/unpaid customer collections queue grouped by party.
 * - Includes non-cancelled, non-CN (and non-estimate/SO/DC) invoices with balanceAmount > 0.01.
 * - Skips system walk-in parties.
 * - Bills within each party are ordered oldest first; entries are sorted by oldestOverdueDays desc, then totalDue desc.
 */
export function buildCollectionsQueue(params: {
  invoices: Invoice[];
  parties: Party[];
  asOfDate?: Date;
}): CollectionsEntry[] {
  const { invoices, parties, asOfDate = new Date() } = params;

  const partyById = new Map<string, Party>();
  const partyByName = new Map<string, Party>();
  for (const p of parties || []) {
    if (!p) continue;
    partyById.set(p.id, p);
    if (p.name && p.name.trim()) {
      partyByName.set(p.name.trim().toLowerCase(), p);
    }
  }

  const groups = new Map<string, CollectionsEntry>();

  for (const inv of invoices || []) {
    if (!inv || inv.isCancelled) continue;
    if (inv.invoiceType && EXCLUDED_INVOICE_TYPES.has(inv.invoiceType)) continue;
    if (typeof inv.balanceAmount !== 'number' || inv.balanceAmount <= 0.01) continue;

    const rawPartyId = (inv.partyId || '').trim();
    const rawPartyName = (inv.partyName || '').trim();
    if (!rawPartyId && !rawPartyName) continue;

    const matchedParty =
      (rawPartyId ? partyById.get(rawPartyId) : undefined) ||
      (rawPartyName ? partyByName.get(rawPartyName.toLowerCase()) : undefined);

    if (
      rawPartyId === SYSTEM_WALK_IN_PARTY_ID ||
      (matchedParty && isSystemParty(matchedParty))
    ) {
      continue;
    }

    const groupKey = rawPartyId || rawPartyName.toLowerCase();
    const overdueDays = getOverdueDays(inv.dueDate || inv.date, asOfDate);

    let entry = groups.get(groupKey);
    if (!entry) {
      entry = {
        partyId: rawPartyId || matchedParty?.id || rawPartyName,
        partyName: matchedParty?.name || rawPartyName || 'Customer',
        phone: matchedParty?.phone || inv.partyPhone || undefined,
        totalDue: 0,
        billCount: 0,
        oldestOverdueDays: 0,
        bucket: '0-30',
        bills: [],
      };
      groups.set(groupKey, entry);
    } else if (!entry.phone && (matchedParty?.phone || inv.partyPhone)) {
      entry.phone = matchedParty?.phone || inv.partyPhone;
    }

    entry.bills.push({
      documentId: inv.id,
      documentNumber: inv.invoiceNumber,
      date: inv.date,
      dueDate: inv.dueDate,
      balanceDue: round2(inv.balanceAmount),
      overdueDays,
    });
  }

  const entries: CollectionsEntry[] = [];
  for (const entry of groups.values()) {
    entry.bills.sort((a, b) => {
      const refDiff = (a.dueDate || a.date || '').localeCompare(b.dueDate || b.date || '');
      if (refDiff !== 0) return refDiff;
      return (a.date || '').localeCompare(b.date || '');
    });

    entry.billCount = entry.bills.length;
    entry.totalDue = round2(entry.bills.reduce((sum, b) => sum + b.balanceDue, 0));
    entry.oldestOverdueDays = Math.max(...entry.bills.map((b) => b.overdueDays));
    entry.bucket = getAgingBucket(entry.oldestOverdueDays);
    entries.push(entry);
  }

  entries.sort((a, b) => {
    if (b.oldestOverdueDays !== a.oldestOverdueDays) {
      return b.oldestOverdueDays - a.oldestOverdueDays;
    }
    if (b.totalDue !== a.totalDue) {
      return b.totalDue - a.totalDue;
    }
    return a.partyName.localeCompare(b.partyName);
  });

  return entries;
}

/**
 * Formats a concise itemized payment reminder message (without phone or URL).
 */
export function buildCollectionReminderMessage(
  entry: CollectionsEntry,
  companyName?: string
): string {
  const fromClause = companyName && companyName.trim() ? ` from ${companyName.trim()}` : '';
  const billSummary = entry.bills
    .map((b) => `#${b.documentNumber} ${formatINR(b.balanceDue)} (${b.date})`)
    .join(', ');
  return `Hello ${entry.partyName}, gentle reminder${fromClause}: ${entry.billCount} bill(s) pending: ${billSummary}. Total due: ${formatINR(entry.totalDue)}. Please ignore if already paid.`;
}

/**
 * Summarizes totals, overdue party count, and aging buckets across queue entries.
 */
export function summarizeCollectionsQueue(entries: CollectionsEntry[]): CollectionsQueueSummary {
  const buckets: Record<AgingBucket, number> = {
    '0-30': 0,
    '31-60': 0,
    '61-90': 0,
    '90+': 0,
  };
  let totalDue = 0;
  let overduePartyCount = 0;

  for (const entry of entries || []) {
    totalDue += entry.totalDue;
    if (entry.oldestOverdueDays > 0) overduePartyCount += 1;
    buckets[entry.bucket] = round2(buckets[entry.bucket] + entry.totalDue);
  }

  return {
    partyCount: (entries || []).length,
    totalDue: round2(totalDue),
    overduePartyCount,
    buckets,
  };
}
