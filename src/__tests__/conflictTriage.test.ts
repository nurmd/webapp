// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import PouchDB from 'pouchdb-browser';
import { classifyConflict, computeTriageCounts } from '../core/sync/conflictTriage.ts';
import { PouchService, type SyncConflict, type PouchSyncState } from '../services/pouchdb.ts';
import { DataSyncTab } from '../components/Settings/tabs/DataSyncTab.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function createRealConflict(
  localDB: PouchDB.Database,
  remoteDB: PouchDB.Database,
  docId: string,
  baseDoc: Record<string, unknown>,
  localPatch: Record<string, unknown>,
  remotePatch: Record<string, unknown>
): Promise<void> {
  const initial = await localDB.put({ _id: docId, ...baseDoc });
  await PouchDB.replicate(localDB, remoteDB);

  const localCurrent = (await localDB.get(docId)) as Record<string, unknown>;
  await localDB.put({ ...localCurrent, ...localPatch, _rev: initial.rev });

  const remoteCurrent = (await remoteDB.get(docId)) as Record<string, unknown> & { _rev?: string };
  await remoteDB.put({ ...remoteCurrent, ...remotePatch, _rev: remoteCurrent._rev });

  await PouchDB.replicate(remoteDB, localDB);
  await PouchDB.replicate(localDB, remoteDB);
}

describe('classifyConflict (pure, read-only)', () => {
  it('classifies default-bank drift as ARBITRARY_ATTRIBUTION when ancestor attribution fields were empty/undefined', () => {
    const ancestor = {
      id: 'INV-1',
      grandTotal: 1000,
      notes: 'orig',
    };
    const winning = {
      ...ancestor,
      bankAccountId: 'bank-hdfc',
      bankAccountName: 'HDFC BE',
    };
    const losing = {
      ...ancestor,
      bankAccountId: 'bank-sbi',
      bankAccountName: 'SBI',
    };

    const res = classifyConflict(ancestor, winning, losing);
    expect(res.triageClass).toBe('ARBITRARY_ATTRIBUTION');
    expect(res.conflictingFields).toEqual(['bankAccountId', 'bankAccountName']);
  });

  it('classifies all supported account-attribution fields when empty in ancestor', () => {
    const ancestor = {
      id: 'TXN-1',
      cashAccountId: '',
      cashAccountName: null,
      amount: 500,
    };
    const winning = {
      ...ancestor,
      cashAccountId: 'cash-1',
      cashAccountName: 'Main Cash',
      fromAccountId: 'bank-a',
      toAccountId: 'bank-b',
      accountId: 'acc-1',
      accountName: 'Acc One',
    };
    const losing = {
      ...ancestor,
      cashAccountId: 'cash-2',
      cashAccountName: 'Petty Cash',
      fromAccountId: 'bank-c',
      toAccountId: 'bank-d',
      accountId: 'acc-2',
      accountName: 'Acc Two',
    };

    const res = classifyConflict(ancestor, winning, losing);
    expect(res.triageClass).toBe('ARBITRARY_ATTRIBUTION');
    expect(res.conflictingFields).toEqual([
      'accountId',
      'accountName',
      'cashAccountId',
      'cashAccountName',
      'fromAccountId',
      'toAccountId',
    ]);
  });

  it('classifies attribution-only overlap as ATTRIBUTION_OVERLAP when ancestor already had a non-empty bank', () => {
    const ancestor = {
      id: 'INV-2',
      bankAccountId: 'bank-original',
      bankAccountName: 'ICICI',
    };
    const winning = { ...ancestor, bankAccountId: 'bank-hdfc', bankAccountName: 'HDFC BE' };
    const losing = { ...ancestor, bankAccountId: 'bank-sbi', bankAccountName: 'SBI' };

    const res = classifyConflict(ancestor, winning, losing);
    expect(res.triageClass).toBe('ATTRIBUTION_OVERLAP');
    expect(res.conflictingFields).toEqual(['bankAccountId', 'bankAccountName']);
  });

  it('classifies attribution-only conflict as ATTRIBUTION_OVERLAP when ancestor is missing', () => {
    const winning = { id: 'INV-3', bankAccountId: 'bank-hdfc', bankAccountName: 'HDFC' };
    const losing = { id: 'INV-3', bankAccountId: 'bank-sbi', bankAccountName: 'SBI' };

    const res = classifyConflict(null, winning, losing);
    expect(res.triageClass).toBe('ATTRIBUTION_OVERLAP');
    expect(res.conflictingFields).toEqual(['bankAccountId', 'bankAccountName']);
  });

  it('classifies mixed attribution + business field conflict as BUSINESS_OVERLAP', () => {
    const ancestor = { id: 'INV-4', grandTotal: 100 };
    const winning = { ...ancestor, bankAccountId: 'bank-hdfc', grandTotal: 200 };
    const losing = { ...ancestor, bankAccountId: 'bank-sbi', grandTotal: 250 };

    const res = classifyConflict(ancestor, winning, losing);
    expect(res.triageClass).toBe('BUSINESS_OVERLAP');
    expect(res.conflictingFields).toEqual(['bankAccountId', 'grandTotal']);
  });

  it('classifies overlaps touching amount, date, party, or items as BUSINESS_OVERLAP', () => {
    const cases: Array<{ name: string; ancestor: Record<string, unknown>; win: Record<string, unknown>; lose: Record<string, unknown>; expected: string[] }> = [
      {
        name: 'amount',
        ancestor: { id: 'V1', totalAmount: 500 },
        win: { id: 'V1', totalAmount: 600 },
        lose: { id: 'V1', totalAmount: 700 },
        expected: ['totalAmount'],
      },
      {
        name: 'date',
        ancestor: { id: 'I1', date: '2026-12-01' },
        win: { id: 'I1', date: '2026-12-02' },
        lose: { id: 'I1', date: '2026-12-03' },
        expected: ['date'],
      },
      {
        name: 'party',
        ancestor: { id: 'I2', partyId: 'P-1', partyName: 'Old' },
        win: { id: 'I2', partyId: 'P-2', partyName: 'Old' },
        lose: { id: 'I2', partyId: 'P-3', partyName: 'Old' },
        expected: ['partyId'],
      },
      {
        name: 'items',
        ancestor: { id: 'I3', items: [{ itemId: 'A', qty: 1 }] },
        win: { id: 'I3', items: [{ itemId: 'A', qty: 2 }] },
        lose: { id: 'I3', items: [{ itemId: 'A', qty: 3 }] },
        expected: ['items'],
      },
    ];

    for (const c of cases) {
      const res = classifyConflict(c.ancestor, c.win, c.lose);
      expect(res.triageClass, c.name).toBe('BUSINESS_OVERLAP');
      expect(res.conflictingFields, c.name).toEqual(c.expected);
    }
  });

  it('classifies strict superset as NEWER_SUPERSET on either winning or conflicting side', () => {
    const ancestor = { id: 'P1', name: 'Acme', updatedAt: '2026-12-01T00:00:00.000Z' };
    const winSuperset = {
      id: 'P1',
      name: 'Acme',
      phone: '9999999999',
      updatedAt: '2026-12-03T00:00:00.000Z',
    };
    const loseOlder = { id: 'P1', name: 'Acme', updatedAt: '2026-12-02T00:00:00.000Z' };

    const resWin = classifyConflict(ancestor, winSuperset, loseOlder);
    expect(resWin.triageClass).toBe('NEWER_SUPERSET');
    expect(resWin.supersetSide).toBe('winning');

    const resLose = classifyConflict(ancestor, loseOlder, winSuperset);
    expect(resLose.triageClass).toBe('NEWER_SUPERSET');
    expect(resLose.supersetSide).toBe('conflicting');
  });

  it('classifies derived-only differences as NEWER_SUPERSET with empty conflictingFields', () => {
    const ancestor = {
      id: 'P2',
      name: 'Beta',
      currentBalance: 100,
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const winning = {
      ...ancestor,
      currentBalance: 250,
      updatedAt: '2026-12-03T00:00:00.000Z',
      syncedAt: '2026-12-03T00:00:00.000Z',
    };
    const losing = {
      ...ancestor,
      currentBalance: 300,
      updatedAt: '2026-12-02T00:00:00.000Z',
      syncedAt: '2026-12-02T00:00:00.000Z',
    };

    const res = classifyConflict(ancestor, winning, losing);
    expect(res.triageClass).toBe('NEWER_SUPERSET');
    expect(res.conflictingFields).toEqual([]);
    expect(res.supersetSide).toBe('winning');
  });

  it('filters volatile/derived fields like syncedAt out of precomputedConflictingFields', () => {
    const ancestor = {
      id: 'INV-PRE',
      bankAccountId: 'bank-icici',
      bankAccountName: 'ICICI',
      syncedAt: '2026-12-01T00:00:00.000Z',
    };
    const winning = {
      ...ancestor,
      bankAccountId: 'bank-hdfc',
      bankAccountName: 'HDFC BE',
      syncedAt: '2026-12-02T00:00:00.000Z',
    };
    const losing = {
      ...ancestor,
      bankAccountId: 'bank-sbi',
      bankAccountName: 'SBI',
      syncedAt: '2026-12-03T00:00:00.000Z',
    };

    const res = classifyConflict(ancestor, winning, losing, [
      'bankAccountId',
      'bankAccountName',
      'syncedAt',
    ]);
    expect(res.triageClass).toBe('ATTRIBUTION_OVERLAP');
    expect(res.conflictingFields).toEqual(['bankAccountId', 'bankAccountName']);
  });

  it('computes exact four-way triage breakdown counts', () => {
    expect(
      computeTriageCounts([
        { triageClass: 'ARBITRARY_ATTRIBUTION' },
        { triageClass: 'NEWER_SUPERSET' },
        { triageClass: 'ATTRIBUTION_OVERLAP' },
        { triageClass: 'ATTRIBUTION_OVERLAP' },
        { triageClass: 'BUSINESS_OVERLAP' },
      ])
    ).toEqual({
      arbitraryAttribution: 1,
      newerSuperset: 1,
      attributionOverlap: 2,
      businessOverlap: 1,
    });
  });
});

describe('Conflict sweep read-only triage guard', () => {
  let localDbName: string;
  let remoteDbName: string;
  let localDB: PouchDB.Database;
  let remoteDB: PouchDB.Database;
  let pouchService: PouchService;

  beforeEach(() => {
    localDbName = 'triage_loc_' + Math.random().toString(36).slice(2);
    remoteDbName = 'triage_rem_' + Math.random().toString(36).slice(2);
    localDB = new PouchDB(localDbName);
    remoteDB = new PouchDB(remoteDbName);

    pouchService = new PouchService();
    const internal = pouchService as unknown as {
      writeQueueTimer: ReturnType<typeof setTimeout> | null;
      isDrainingWriteQueue: boolean;
      localDB: PouchDB.Database;
      explicitConflicts: Map<string, SyncConflict>;
    };
    if (internal.writeQueueTimer) {
      clearTimeout(internal.writeQueueTimer);
      internal.writeQueueTimer = null;
    }
    internal.isDrainingWriteQueue = false;
    internal.localDB = localDB;
    internal.explicitConflicts.clear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    const internal = pouchService as unknown as {
      writeQueueTimer: ReturnType<typeof setTimeout> | null;
    };
    if (internal.writeQueueTimer) {
      clearTimeout(internal.writeQueueTimer);
      internal.writeQueueTimer = null;
    }
    try {
      await localDB.destroy();
    } catch {
      // ignore teardown errors
    }
    try {
      await remoteDB.destroy();
    } catch {
      // ignore teardown errors
    }
  });

  it('classifies all 4 classes and exposes triageCounts without calling localDB.put or localDB.remove', async () => {
    // 1. ARBITRARY_ATTRIBUTION (bankAccountId/Name empty in ancestor)
    await createRealConflict(
      localDB,
      remoteDB,
      'invoice:INV-ATTR',
      { id: 'INV-ATTR', docType: 'invoice', grandTotal: 1000 },
      { bankAccountId: 'bank-hdfc', bankAccountName: 'HDFC BE' },
      { bankAccountId: 'bank-sbi', bankAccountName: 'SBI' }
    );

    // 2. ATTRIBUTION_OVERLAP (bankAccountId/Name non-empty in ancestor)
    await createRealConflict(
      localDB,
      remoteDB,
      'invoice:INV-ATTR-OV',
      {
        id: 'INV-ATTR-OV',
        docType: 'invoice',
        grandTotal: 1000,
        bankAccountId: 'bank-icici',
        bankAccountName: 'ICICI',
      },
      { bankAccountId: 'bank-hdfc', bankAccountName: 'HDFC BE' },
      { bankAccountId: 'bank-sbi', bankAccountName: 'SBI' }
    );

    // 3. BUSINESS_OVERLAP (both changed salePrice)
    await createRealConflict(
      localDB,
      remoteDB,
      'item:ITM-BIZ',
      { id: 'ITM-BIZ', docType: 'item', name: 'Sugar', salePrice: 40 },
      { salePrice: 45 },
      { salePrice: 50 }
    );

    // 4. NEWER_SUPERSET (no common ancestor, one side has extra non-derived field)
    await localDB.put({
      _id: 'party:PTY-SUP',
      id: 'PTY-SUP',
      docType: 'party',
      name: 'Gamma',
      phone: '99999',
    });
    await remoteDB.put({ _id: 'party:PTY-SUP', id: 'PTY-SUP', docType: 'party', name: 'Gamma' });
    await PouchDB.replicate(remoteDB, localDB);

    const putSpy = vi.spyOn(localDB, 'put');
    const removeSpy = vi.spyOn(localDB, 'remove');

    const conflicts = await pouchService.refreshConflicts();
    expect(putSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    expect(conflicts).toHaveLength(4);

    expect(pouchService.getSyncState().triageCounts).toEqual({
      arbitraryAttribution: 1,
      newerSuperset: 1,
      attributionOverlap: 1,
      businessOverlap: 1,
    });

    const attr = conflicts.find((c) => c.docId === 'invoice:INV-ATTR');
    expect(attr?.triageClass).toBe('ARBITRARY_ATTRIBUTION');
    expect(attr?.conflictingFields).toEqual(['bankAccountId', 'bankAccountName']);

    const attrOv = conflicts.find((c) => c.docId === 'invoice:INV-ATTR-OV');
    expect(attrOv?.triageClass).toBe('ATTRIBUTION_OVERLAP');
    expect(attrOv?.conflictingFields).toEqual(['bankAccountId', 'bankAccountName']);

    const biz = conflicts.find((c) => c.docId === 'item:ITM-BIZ');
    expect(biz?.triageClass).toBe('BUSINESS_OVERLAP');
    expect(biz?.conflictingFields).toEqual(['salePrice']);

    const superset = conflicts.find((c) => c.docId === 'party:PTY-SUP');
    expect(superset?.triageClass).toBe('NEWER_SUPERSET');
  });
});

describe('DataSyncTab triage summary bar and class badges', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    if (typeof globalThis.localStorage !== 'undefined') {
      globalThis.localStorage.clear();
    }
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root!.unmount();
      });
      root = null;
    }
    container.remove();
  });

  it('renders all four triage summary counts and per-conflict class badges with no bulk actions', async () => {
    const conflicts: SyncConflict[] = [
      {
        id: 'invoice:INV-1#2-b',
        docId: 'invoice:INV-1',
        docType: 'invoice',
        entityId: 'INV-1',
        winningRev: '2-a',
        conflictingRev: '2-b',
        winningDoc: { id: 'INV-1', bankAccountId: 'hdfc' },
        conflictingDoc: { id: 'INV-1', bankAccountId: 'sbi' },
        triageClass: 'ARBITRARY_ATTRIBUTION',
        conflictingFields: ['bankAccountId', 'bankAccountName'],
        detectedAt: '2026-12-03T10:00:00.000Z',
      },
      {
        id: 'party:P-1#2-b',
        docId: 'party:P-1',
        docType: 'party',
        entityId: 'P-1',
        winningRev: '2-a',
        conflictingRev: '2-b',
        winningDoc: { id: 'P-1', name: 'A', phone: '999' },
        conflictingDoc: { id: 'P-1', name: 'A' },
        triageClass: 'NEWER_SUPERSET',
        detectedAt: '2026-12-03T10:00:00.000Z',
      },
      {
        id: 'invoice:INV-2#2-b',
        docId: 'invoice:INV-2',
        docType: 'invoice',
        entityId: 'INV-2',
        winningRev: '2-a',
        conflictingRev: '2-b',
        winningDoc: {
          id: 'INV-2',
          bankAccountId: 'hdfc',
          bankAccountName: 'HDFC BE',
          syncedAt: '2026-12-02T00:00:00.000Z',
        },
        conflictingDoc: {
          id: 'INV-2',
          bankAccountId: 'sbi',
          bankAccountName: 'SBI',
          syncedAt: '2026-12-03T00:00:00.000Z',
        },
        triageClass: 'ATTRIBUTION_OVERLAP',
        conflictingFields: ['bankAccountId', 'bankAccountName', 'syncedAt'],
        detectedAt: '2026-12-03T10:00:00.000Z',
      },
      {
        id: 'item:I-1#2-b',
        docId: 'item:I-1',
        docType: 'item',
        entityId: 'I-1',
        winningRev: '2-a',
        conflictingRev: '2-b',
        winningDoc: { id: 'I-1', salePrice: 10 },
        conflictingDoc: { id: 'I-1', salePrice: 20 },
        triageClass: 'BUSINESS_OVERLAP',
        conflictingFields: ['salePrice'],
        detectedAt: '2026-12-03T10:00:00.000Z',
      },
    ];

    const syncState: PouchSyncState = {
      status: 'synced',
      remoteUrl: '',
      pendingChanges: 0,
      conflicts,
      conflictsCount: conflicts.length,
      triageCounts: computeTriageCounts(conflicts),
    };

    await act(async () => {
      root!.render(
        React.createElement(DataSyncTab, {
          isSyncingProfile: false,
          lastProfileSyncTime: 'Just now',
          handleSyncAllSettingsAcrossDevices: vi.fn(),
          profileSyncNotice: null,
          setIsPairQrModalOpen: vi.fn(),
          setIsImportProfileModalOpen: vi.fn(),
          syncState,
          handleSyncNow: vi.fn(),
          isSyncStarting: false,
          isSyncConfigOpen: false,
          setIsSyncConfigOpen: vi.fn(),
          syncUrlInput: '',
          setSyncUrlInput: vi.fn(),
          handleConnectSync: vi.fn(),
          handleStopSync: vi.fn(),
          conflicts,
          handleResolveConflict: vi.fn(),
        })
      );
    });

    const summary = container.querySelector('[data-testid="conflict-triage-summary"]');
    expect(summary?.textContent).toContain('Arbitrary attribution: 1');
    expect(summary?.textContent).toContain('Newer superset: 1');
    expect(summary?.textContent).toContain('Attribution overlap: 1');
    expect(summary?.textContent).toContain('Business overlap: 1');

    expect(
      container.querySelector('[data-testid="conflict-triage-badge-invoice:INV-1"]')?.textContent
    ).toBe('Arbitrary attribution');
    expect(
      container.querySelector('[data-testid="conflict-triage-badge-party:P-1"]')?.textContent
    ).toBe('Newer superset');
    expect(
      container.querySelector('[data-testid="conflict-triage-badge-invoice:INV-2"]')?.textContent
    ).toBe('Attribution overlap');
    expect(
      container.querySelector('[data-testid="conflict-triage-badge-item:I-1"]')?.textContent
    ).toBe('Business overlap');

    // Volatile syncedAt is filtered out of conflicting-fields chips
    const inv2Chips = container.querySelector('[data-testid="conflict-fields-invoice:INV-2"]');
    expect(inv2Chips?.textContent).toContain('bankAccountId');
    expect(inv2Chips?.textContent).not.toContain('syncedAt');

    // Expanding INV-2 places syncedAt in muted Metadata / Derived, not Changed Fields
    const toggleBtn = container.querySelector(
      '[data-testid="conflict-details-toggle-invoice:INV-2#2-b"]'
    ) as HTMLButtonElement;
    await act(async () => {
      toggleBtn.click();
    });
    expect(
      container.querySelector('[data-testid="conflict-changed-fields-heading-invoice:INV-2#2-b"]')
        ?.textContent
    ).toBe('Changed Fields (2)');
    expect(
      container.querySelector('[data-testid="conflict-changed-fields-invoice:INV-2#2-b"]')
        ?.textContent
    ).not.toContain('syncedAt');
    expect(
      container.querySelector('[data-testid="conflict-derived-fields-invoice:INV-2#2-b"]')
        ?.textContent
    ).toContain('syncedAt');

    const buttonTexts = Array.from(container.querySelectorAll('button')).map((b) =>
      (b.textContent || '').toLowerCase()
    );
    expect(
      buttonTexts.some(
        (t) =>
          t.includes('merge all') ||
          t.includes('resolve all') ||
          t.includes('keep all') ||
          t.includes('auto-resolve')
      )
    ).toBe(false);
  });
});
