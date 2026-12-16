import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

class TestStorage implements Storage {
  private store: Map<string, string> = new Map();
  get length(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

const testStorage = new TestStorage();
Object.defineProperty(globalThis, 'localStorage', {
  value: testStorage,
  writable: true,
  configurable: true,
});

import { pouch, CONFLICT_SWEEP_DEBOUNCE_MS } from '../services/pouchdb.ts';

describe('Sprint 5a — U15 Conflict Sweep Coalescing & Single Scan', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    testStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('coalesces 5 consecutive writes into 1 allDocs scan after the debounce window', async () => {
    const svc = pouch as any;
    svc.conflictSweepTimer = null;
    svc.conflictSweepPromise = null;

    const allDocsSpy = vi.spyOn(svc.localDB, 'allDocs').mockResolvedValue({ rows: [] });
    vi.spyOn(svc.localDB, 'get').mockRejectedValue({ status: 404 });
    vi.spyOn(svc.localDB, 'put').mockResolvedValue({ ok: true, id: 'x', rev: '1-a' });

    for (let i = 1; i <= 5; i++) {
      await pouch.putDoc('item', { id: `u15-item-${i}`, name: `Item ${i}` });
    }

    // Zero scans before debounce timer fires
    expect(allDocsSpy).toHaveBeenCalledTimes(0);

    await vi.advanceTimersByTimeAsync(CONFLICT_SWEEP_DEBOUNCE_MS);
    expect(allDocsSpy).toHaveBeenCalledTimes(1);
  });

  it('runs one immediate scan on forced getConflicts() after debounced writes without duplicating the sweep', async () => {
    const svc = pouch as any;
    svc.conflictSweepTimer = null;
    svc.conflictSweepPromise = null;

    const allDocsSpy = vi.spyOn(svc.localDB, 'allDocs').mockResolvedValue({ rows: [] });
    vi.spyOn(svc.localDB, 'get').mockRejectedValue({ status: 404 });
    vi.spyOn(svc.localDB, 'put').mockResolvedValue({ ok: true, id: 'x', rev: '1-a' });

    for (let i = 1; i <= 5; i++) {
      await pouch.putDoc('item', { id: `u15-forced-${i}`, name: `Item ${i}` });
    }
    expect(allDocsSpy).toHaveBeenCalledTimes(0);

    const conflicts = await pouch.getConflicts();
    expect(conflicts).toEqual([]);
    expect(allDocsSpy).toHaveBeenCalledTimes(1);

    // Advancing past the original debounce window must not fire a second scan
    await vi.advanceTimersByTimeAsync(CONFLICT_SWEEP_DEBOUNCE_MS * 2);
    expect(allDocsSpy).toHaveBeenCalledTimes(1);
  });

  it('performs exactly one allDocs scan when getConflicts() is called directly', async () => {
    const svc = pouch as any;
    const allDocsSpy = vi.spyOn(svc.localDB, 'allDocs').mockResolvedValue({ rows: [] });

    await pouch.getConflicts();
    expect(allDocsSpy).toHaveBeenCalledTimes(1);
  });

  it('purges redundant derived-only conflict branches and retains genuinely divergent conflicts in a single scan', async () => {
    const svc = pouch as any;
    svc.autoResolvedConflictCount = 0;

    const redundantWin = {
      _id: 'party:p-red',
      _rev: '2-win',
      id: 'p-red',
      docType: 'party',
      name: 'Alpha Traders',
      syncedAt: '2026-12-01T10:00:00Z',
      _conflicts: ['2-lose-red'],
    };
    const redundantLose = {
      _id: 'party:p-red',
      _rev: '2-lose-red',
      id: 'p-red',
      docType: 'party',
      name: 'Alpha Traders',
      syncedAt: '2026-12-01T09:00:00Z',
    };

    const divergentWin = {
      _id: 'party:p-div',
      _rev: '2-win-div',
      id: 'p-div',
      docType: 'party',
      name: 'Beta Enterprises',
      _conflicts: ['2-lose-div'],
    };
    const divergentLose = {
      _id: 'party:p-div',
      _rev: '2-lose-div',
      id: 'p-div',
      docType: 'party',
      name: 'Beta Corp Renamed',
    };

    const allDocsSpy = vi.spyOn(svc.localDB, 'allDocs').mockResolvedValue({
      rows: [
        { id: 'party:p-red', doc: redundantWin },
        { id: 'party:p-div', doc: divergentWin },
      ],
    });
    vi.spyOn(svc.localDB, 'get').mockImplementation(async (...args: any[]) => {
      const [docId, opts] = args as [string, { rev?: string } | undefined];
      if (docId === 'party:p-red' && opts?.rev === '2-lose-red') return redundantLose;
      if (docId === 'party:p-div' && opts?.rev === '2-lose-div') return divergentLose;
      throw { status: 404 };
    });
    const removeSpy = vi.spyOn(svc.localDB, 'remove').mockResolvedValue({ ok: true });

    const conflicts = await pouch.refreshConflicts();

    expect(allDocsSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy).toHaveBeenCalledWith('party:p-red', '2-lose-red');
    expect(svc.autoResolvedConflictCount).toBe(1);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].docId).toBe('party:p-div');
    expect(conflicts[0].conflictingRev).toBe('2-lose-div');
  });
});
