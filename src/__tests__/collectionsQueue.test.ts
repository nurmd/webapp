// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import {
  buildCollectionsQueue,
  buildCollectionReminderMessage,
  summarizeCollectionsQueue,
} from '../core/accounting/collectionsQueue.ts';
import {
  COLLECTION_FOLLOWUPS_STORAGE_KEY,
  clearSnooze,
  getFollowup,
  isSnoozed,
  loadCollectionFollowups,
  saveCollectionFollowups,
  setFollowupNote,
  snoozeParty,
} from '../core/utils/collectionFollowups.ts';
import { SYSTEM_WALK_IN_PARTY_ID } from '../core/utils/systemParties.ts';
import type { Invoice } from '../models/invoice.ts';
import type { Party } from '../models/party.ts';

class TestStorage implements Storage {
  private store = new Map<string, string>();
  get length() { return this.store.size; }
  clear() { this.store.clear(); }
  getItem(key: string) { return this.store.has(key) ? this.store.get(key)! : null; }
  key(index: number) { return Array.from(this.store.keys())[index] ?? null; }
  removeItem(key: string) { this.store.delete(key); }
  setItem(key: string, value: string) { this.store.set(key, String(value)); }
}

const testStorage = new TestStorage();
Object.defineProperty(globalThis, 'localStorage', { value: testStorage, writable: true, configurable: true });

function makeParty(overrides: Partial<Party> = {}): Party {
  return {
    id: 'PTY-1',
    name: 'Sharma Hardware',
    type: 'CUSTOMER',
    phone: '9876543210',
    billingAddress: 'Pune',
    stateCode: '27',
    currentBalance: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 'INV-1',
    invoiceNumber: 'INV-001',
    invoiceType: 'B2CS',
    isGstInvoice: true,
    date: '2026-10-01',
    partyId: 'PTY-1',
    partyName: 'Sharma Hardware',
    partyAddress: 'Pune',
    partyStateCode: '27',
    placeOfSupplyStateCode: '27',
    isIntraState: true,
    items: [],
    totalGrossAmount: 1000,
    totalDiscount: 0,
    totalTaxableAmount: 1000,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalCess: 0,
    totalTax: 0,
    roundOff: 0,
    grandTotal: 1000,
    amountInWords: 'One Thousand Rupees Only',
    paymentMode: 'CREDIT',
    paymentStatus: 'UNPAID',
    paidAmount: 0,
    balanceAmount: 1000,
    createdAt: '2026-10-01T10:00:00.000Z',
    updatedAt: '2026-10-01T10:00:00.000Z',
    ...overrides,
  };
}

describe('collectionsQueue & collectionFollowups', () => {
  beforeEach(() => {
    testStorage.clear();
  });

  it('builds queue with grouping, sorting, dueDate fallback, buckets, and filters out cancelled/CN/settled/walk-in', () => {
    const asOfDate = new Date(2026, 11, 21); // 2026-12-21
    const parties: Party[] = [
      makeParty({ id: 'PTY-A', name: 'Alpha Contractors', phone: '9876543210' }),
      makeParty({ id: 'PTY-B', name: 'Beta Builders', phone: '9123456789' }),
      makeParty({ id: SYSTEM_WALK_IN_PARTY_ID, name: 'Walk-in Customer', isSystem: true }),
    ];
    const invoices: Invoice[] = [
      // PTY-A: 100 days overdue (date fallback) + 10 days overdue -> bucket 90+, total 3000
      makeInvoice({ id: 'inv-1', invoiceNumber: 'INV-001', partyId: 'PTY-A', partyName: 'Alpha Contractors', date: '2026-09-12', balanceAmount: 2000 }),
      makeInvoice({ id: 'inv-2', invoiceNumber: 'INV-002', partyId: 'PTY-A', partyName: 'Alpha Contractors', date: '2026-12-01', dueDate: '2026-12-11', balanceAmount: 1000 }),
      // PTY-B: 45 days overdue via dueDate -> bucket 31-60, total 1500
      makeInvoice({ id: 'inv-3', invoiceNumber: 'INV-003', partyId: 'PTY-B', partyName: 'Beta Builders', date: '2026-10-01', dueDate: '2026-11-06', balanceAmount: 1500 }),
      // Ignored docs:
      makeInvoice({ id: 'inv-cancel', isCancelled: true, partyId: 'PTY-B', partyName: 'Beta Builders', balanceAmount: 5000 }),
      makeInvoice({ id: 'inv-cn', invoiceType: 'CREDIT_NOTE', partyId: 'PTY-B', partyName: 'Beta Builders', balanceAmount: 500 }),
      makeInvoice({ id: 'inv-settled', partyId: 'PTY-B', partyName: 'Beta Builders', balanceAmount: 0.01 }),
      makeInvoice({ id: 'inv-walkin', partyId: SYSTEM_WALK_IN_PARTY_ID, partyName: 'Walk-in Customer', balanceAmount: 900 }),
    ];

    const queue = buildCollectionsQueue({ invoices, parties, asOfDate });
    expect(queue.map((e) => e.partyId)).toEqual(['PTY-A', 'PTY-B']);

    expect(queue[0].totalDue).toBe(3000);
    expect(queue[0].billCount).toBe(2);
    expect(queue[0].oldestOverdueDays).toBe(100);
    expect(queue[0].bucket).toBe('90+');
    expect(queue[0].bills.map((b) => b.documentNumber)).toEqual(['INV-001', 'INV-002']);

    expect(queue[1].totalDue).toBe(1500);
    expect(queue[1].oldestOverdueDays).toBe(45);
    expect(queue[1].bucket).toBe('31-60');

    const summary = summarizeCollectionsQueue(queue);
    expect(summary).toEqual({
      partyCount: 2,
      totalDue: 4500,
      overduePartyCount: 2,
      buckets: { '0-30': 0, '31-60': 1500, '61-90': 0, '90+': 3000 },
    });

    const msg = buildCollectionReminderMessage(queue[0], 'Bharat Hardware');
    expect(msg).toContain('Alpha Contractors');
    expect(msg).toContain('Bharat Hardware');
    expect(msg).toContain('#INV-001');
    expect(msg).toContain('#INV-002');
    expect(msg).toContain('Total due:');
    expect(msg).not.toContain('http');
  });

  it('handles snooze, clearSnooze, notes immutably and round-trips through localStorage', () => {
    const base = new Date('2026-12-21T06:00:00.000Z');
    const initial = {};

    const snoozed = snoozeParty(initial, 'PTY-1', 7, base);
    // Input map not mutated
    expect(Object.keys(initial)).toHaveLength(0);
    expect(isSnoozed(snoozed, 'PTY-1', new Date('2026-12-25T00:00:00.000Z'))).toBe(true);
    expect(isSnoozed(snoozed, 'PTY-1', new Date('2026-12-29T00:00:00.000Z'))).toBe(false);

    const withNote = setFollowupNote(snoozed, 'PTY-1', '  Promised Friday  ', base);
    expect(getFollowup(snoozed, 'PTY-1')?.note).toBeUndefined(); // previous map unmutated
    expect(getFollowup(withNote, 'PTY-1')?.note).toBe('Promised Friday');
    expect(isSnoozed(withNote, 'PTY-1', base)).toBe(true);

    saveCollectionFollowups(withNote);
    expect(testStorage.getItem(COLLECTION_FOLLOWUPS_STORAGE_KEY)).toBeTruthy();
    const loaded = loadCollectionFollowups();
    expect(getFollowup(loaded, 'PTY-1')?.note).toBe('Promised Friday');

    const cleared = clearSnooze(loaded, 'PTY-1', base);
    expect(isSnoozed(cleared, 'PTY-1', base)).toBe(false);
    expect(getFollowup(cleared, 'PTY-1')?.note).toBe('Promised Friday');
  });
});
