// @vitest-environment happy-dom
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';

class TestStorage implements Storage {
  private store: Map<string, string> = new Map();
  get length(): number { return this.store.size; }
  clear(): void { this.store.clear(); }
  getItem(key: string): string | null { return this.store.has(key) ? this.store.get(key)! : null; }
  key(index: number): string | null { return Array.from(this.store.keys())[index] ?? null; }
  removeItem(key: string): void { this.store.delete(key); }
  setItem(key: string, value: string): void { this.store.set(key, String(value)); }
}

const testStorage = new TestStorage();
Object.defineProperty(globalThis, 'localStorage', { value: testStorage, writable: true, configurable: true });
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'localStorage', { value: testStorage, writable: true, configurable: true });
}

vi.mock('../services/pouchdb.ts', () => ({
  pouch: {
    putDoc: vi.fn(),
    deleteDoc: vi.fn(),
    getAllDocs: vi.fn(async () => []),
    getSyncState: vi.fn(() => ({ isSyncing: false, isOnline: true })),
    subscribeSync: vi.fn(() => () => {}),
    syncNow: vi.fn(),
    startSync: vi.fn(),
    stopSync: vi.fn(),
    migrateFromLocalStorage: vi.fn(async () => {}),
  },
}));

import { CollectionsModal } from '../components/Parties/CollectionsModal.tsx';
import { buildCollectionsQueue } from '../core/accounting/collectionsQueue.ts';
import { loadCollectionFollowups } from '../core/utils/collectionFollowups.ts';
import type { Invoice } from '../models/invoice.ts';
import type { Party } from '../models/party.ts';

const sampleParty: Party = {
  id: 'PTY-COL-1',
  name: 'Gupta Traders',
  type: 'CUSTOMER',
  phone: '9876543210',
  billingAddress: 'Pune',
  stateCode: '27',
  currentBalance: 2500,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const sampleInvoice: Invoice = {
  id: 'INV-COL-1',
  invoiceNumber: 'INV-501',
  invoiceType: 'B2CS',
  isGstInvoice: true,
  date: '2026-10-01',
  partyId: sampleParty.id,
  partyName: sampleParty.name,
  partyAddress: 'Pune',
  partyStateCode: '27',
  placeOfSupplyStateCode: '27',
  isIntraState: true,
  items: [],
  totalGrossAmount: 2500,
  totalDiscount: 0,
  totalTaxableAmount: 2500,
  totalCgst: 0,
  totalSgst: 0,
  totalIgst: 0,
  totalCess: 0,
  totalTax: 0,
  roundOff: 0,
  grandTotal: 2500,
  amountInWords: 'Two Thousand Five Hundred Rupees Only',
  paymentMode: 'CREDIT',
  paymentStatus: 'UNPAID',
  paidAmount: 0,
  balanceAmount: 2500,
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-01T10:00:00.000Z',
};

describe('CollectionsModal UI', () => {
  let container: HTMLDivElement;
  let root: Root;
  let openSpy: MockInstance<typeof window.open>;

  beforeEach(() => {
    testStorage.clear();
    openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    openSpy.mockRestore();
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('opens WhatsApp reminder URL, saves follow-up note, and snoozes across remounts', async () => {
    const entries = buildCollectionsQueue({
      invoices: [sampleInvoice],
      parties: [sampleParty],
      asOfDate: new Date(2026, 11, 21),
    });

    await act(async () => {
      root.render(
        <CollectionsModal
          isOpen={true}
          entries={entries}
          companyName="Bharat Hardware"
          onClose={vi.fn()}
        />
      );
    });

    const row = container.querySelector('[data-testid="collections-row-PTY-COL-1"]')!;
    expect(row).not.toBeNull();
    expect(row.textContent).toContain('Gupta Traders');

    // 1. WhatsApp action builds wa.me URL with phone and reminder message
    const waBtn = Array.from(row.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('WhatsApp')
    )!;
    await act(async () => {
      waBtn.click();
    });
    expect(openSpy).toHaveBeenCalledTimes(1);
    const openedUrl = String(openSpy.mock.calls[0][0]);
    expect(openedUrl).toContain('919876543210');
    expect(decodeURIComponent(openedUrl)).toContain('INV-501');
    expect(decodeURIComponent(openedUrl)).toContain('Bharat Hardware');

    // 2. Inline note persists
    const addNoteBtn = Array.from(row.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add note')
    )!;
    await act(async () => {
      addNoteBtn.click();
    });
    const noteInput = container.querySelector('input[type="text"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(noteInput, 'Calling Monday');
      noteInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const saveNoteBtn = Array.from(row.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Save'
    )!;
    await act(async () => {
      saveNoteBtn.click();
    });
    expect(loadCollectionFollowups()['PTY-COL-1']?.note).toBe('Calling Monday');

    // 3. Snooze hides row and survives remount
    const snoozeBtn = Array.from(row.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Snooze 7d')
    )!;
    await act(async () => {
      snoozeBtn.click();
    });
    expect(container.querySelector('[data-testid="collections-row-PTY-COL-1"]')).toBeNull();
    expect(container.querySelector('[data-testid="toggle-snoozed-btn"]')?.textContent).toContain(
      'Show snoozed (1)'
    );

    // Remount modal and confirm snooze + note persisted
    await act(async () => {
      root.render(
        <CollectionsModal
          isOpen={false}
          entries={entries}
          companyName="Bharat Hardware"
          onClose={vi.fn()}
        />
      );
    });
    await act(async () => {
      root.render(
        <CollectionsModal
          isOpen={true}
          entries={entries}
          companyName="Bharat Hardware"
          onClose={vi.fn()}
        />
      );
    });
    expect(container.querySelector('[data-testid="collections-row-PTY-COL-1"]')).toBeNull();

    const toggleBtn = container.querySelector('[data-testid="toggle-snoozed-btn"]') as HTMLButtonElement;
    await act(async () => {
      toggleBtn.click();
    });
    const restoredRow = container.querySelector('[data-testid="collections-row-PTY-COL-1"]');
    expect(restoredRow).not.toBeNull();
    expect(restoredRow?.textContent).toContain('Calling Monday');
  });
});
