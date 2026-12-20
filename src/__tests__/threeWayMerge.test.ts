// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import PouchDB from 'pouchdb-browser';
import { threeWayMerge } from '../core/sync/threeWayMerge.ts';
import {
  CONFLICT_POLICY,
  SAFE_THREE_WAY_MERGE_ENABLED,
} from '../services/conflictPolicy.ts';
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

describe('threeWayMerge (pure)', () => {
  it('merges disjoint top-level fields and keeps newest updatedAt', () => {
    const base = {
      id: 'P1',
      name: 'Acme',
      phone: '1111111111',
      email: 'old@example.com',
      updatedAt: '2026-12-01T10:00:00.000Z',
    };
    const local = {
      ...base,
      phone: '2222222222',
      updatedAt: '2026-12-02T10:00:00.000Z',
    };
    const remote = {
      ...base,
      email: 'new@example.com',
      updatedAt: '2026-12-03T10:00:00.000Z',
    };

    const res = threeWayMerge(base, local, remote);
    expect(res.conflictingFields).toEqual([]);
    expect(res.mergedFields).toEqual(['email', 'phone']);
    expect(res.merged).toEqual({
      id: 'P1',
      name: 'Acme',
      phone: '2222222222',
      email: 'new@example.com',
      updatedAt: '2026-12-03T10:00:00.000Z',
    });
  });

  it('returns merged=null and lists conflicting fields when both sides change the same field differently', () => {
    const base = { id: 'P1', name: 'Original', phone: '111', notes: 'base' };
    const local = { ...base, name: 'Local Name', notes: 'local note' };
    const remote = { ...base, name: 'Remote Name', phone: '222' };

    const res = threeWayMerge(base, local, remote);
    expect(res.merged).toBeNull();
    expect(res.conflictingFields).toEqual(['name']);
    expect(res.mergedFields).toEqual([]);
  });

  it('takes the changed side when the other side is unchanged', () => {
    const base = { id: 'P1', name: 'Acme', city: 'Pune' };
    const local = { ...base };
    const remote = { ...base, city: 'Mumbai' };

    const res = threeWayMerge(base, local, remote);
    expect(res.conflictingFields).toEqual([]);
    expect(res.mergedFields).toEqual(['city']);
    expect(res.merged).toEqual({ id: 'P1', name: 'Acme', city: 'Mumbai' });
  });

  it('merges when only derived/volatile fields differ', () => {
    const base = {
      id: 'P1',
      name: 'Acme',
      currentBalance: 100,
      grandTotal: 500,
      grandTotalPaise: 50000,
      updatedAt: '2026-12-01T10:00:00.000Z',
      syncedAt: '2026-12-01T10:00:00.000Z',
    };
    const local = {
      ...base,
      currentBalance: 250,
      updatedAt: '2026-12-02T10:00:00.000Z',
      syncedAt: '2026-12-02T10:00:00.000Z',
    };
    const remote = {
      ...base,
      currentBalance: 300,
      updatedAt: '2026-12-04T10:00:00.000Z',
      syncedAt: '2026-12-04T10:00:00.000Z',
    };

    const res = threeWayMerge(base, local, remote);
    expect(res.conflictingFields).toEqual([]);
    expect(res.merged).not.toBeNull();
    expect(res.merged!.name).toBe('Acme');
    expect(res.merged!.updatedAt).toBe('2026-12-04T10:00:00.000Z');
  });

  it('keeps *Paise twin aligned with the branch whose rupee field won', () => {
    const base = {
      id: 'INV-1',
      grandTotal: 1000,
      grandTotalPaise: 100000,
      notes: 'old',
      updatedAt: '2026-12-01T10:00:00.000Z',
    };
    const local = {
      ...base,
      notes: 'local note',
      updatedAt: '2026-12-02T10:00:00.000Z',
    };
    const remote = {
      ...base,
      grandTotal: 1500,
      grandTotalPaise: 150000,
      updatedAt: '2026-12-03T10:00:00.000Z',
    };

    const res = threeWayMerge(base, local, remote);
    expect(res.conflictingFields).toEqual([]);
    expect(res.merged).toEqual({
      id: 'INV-1',
      grandTotal: 1500,
      grandTotalPaise: 150000,
      notes: 'local note',
      updatedAt: '2026-12-03T10:00:00.000Z',
    });
  });

  it('merges when both sides change the same field to the same value', () => {
    const base = { id: 'P1', phone: '111' };
    const local = { id: 'P1', phone: '999' };
    const remote = { id: 'P1', phone: '999' };

    const res = threeWayMerge(base, local, remote);
    expect(res.conflictingFields).toEqual([]);
    expect(res.merged).toEqual({ id: 'P1', phone: '999' });
  });

  it('treats arrays as whole values: one-sided change merges, both-sided different changes conflict', () => {
    const base = { id: 'I1', tags: ['a', 'b'] };
    const localOne = { id: 'I1', tags: ['a', 'b', 'c'] };
    const remoteUnchanged = { id: 'I1', tags: ['a', 'b'] };

    const mergedOne = threeWayMerge(base, localOne, remoteUnchanged);
    expect(mergedOne.conflictingFields).toEqual([]);
    expect(mergedOne.merged).toEqual({ id: 'I1', tags: ['a', 'b', 'c'] });

    const remoteOther = { id: 'I1', tags: ['a', 'x'] };
    const conflicted = threeWayMerge(base, localOne, remoteOther);
    expect(conflicted.merged).toBeNull();
    expect(conflicted.conflictingFields).toEqual(['tags']);
  });

  it('handles deleted field on one side (and conflicts with edit on the other)', () => {
    const base = { id: 'P1', name: 'Acme', nickname: 'Acm' };
    const localDeleted = { id: 'P1', name: 'Acme' };
    const remoteEditedOther = { id: 'P1', name: 'Acme Corp', nickname: 'Acm' };

    const merged = threeWayMerge(base, localDeleted, remoteEditedOther);
    expect(merged.conflictingFields).toEqual([]);
    expect(merged.merged).toEqual({ id: 'P1', name: 'Acme Corp' });
    expect('nickname' in merged.merged!).toBe(false);

    const remoteEditedDeleted = { id: 'P1', name: 'Acme', nickname: 'AC' };
    const conflicted = threeWayMerge(base, localDeleted, remoteEditedDeleted);
    expect(conflicted.merged).toBeNull();
    expect(conflicted.conflictingFields).toEqual(['nickname']);
  });

  it('merges disjoint keys inside nested plain objects and reports dot-paths on nested conflict', () => {
    const base = { id: 'P1', meta: { city: 'Pune', pincode: '411001' } };
    const local = { id: 'P1', meta: { city: 'Mumbai', pincode: '411001' } };
    const remote = { id: 'P1', meta: { city: 'Pune', pincode: '400001' } };

    const merged = threeWayMerge(base, local, remote);
    expect(merged.conflictingFields).toEqual([]);
    expect(merged.merged).toEqual({ id: 'P1', meta: { city: 'Mumbai', pincode: '400001' } });

    const remoteConflict = { id: 'P1', meta: { city: 'Nashik', pincode: '411001' } };
    const conflicted = threeWayMerge(base, local, remoteConflict);
    expect(conflicted.merged).toBeNull();
    expect(conflicted.conflictingFields).toEqual(['meta.city']);
  });

  it('returns merged=null when base/ancestor is missing', () => {
    const res = threeWayMerge(null, { id: 'P1', a: 1 }, { id: 'P1', b: 2 });
    expect(res.merged).toBeNull();
    expect(res.conflictingFields).toEqual([]);
  });

  it('returns merged=null when any branch is deleted', () => {
    const res = threeWayMerge(
      { id: 'P1', a: 1 },
      { id: 'P1', a: 1, _deleted: true },
      { id: 'P1', a: 2 }
    );
    expect(res.merged).toBeNull();
    expect(res.conflictingFields).toEqual(['_deleted']);
  });
});

describe('PouchService conflict sweep with safe three-way merge', () => {
  let localDbName: string;
  let remoteDbName: string;
  let localDB: PouchDB.Database;
  let remoteDB: PouchDB.Database;
  let pouchService: PouchService;

  beforeEach(() => {
    localDbName = 'safe_merge_loc_' + Math.random().toString(36).slice(2);
    remoteDbName = 'safe_merge_rem_' + Math.random().toString(36).slice(2);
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

  it('keeps CONFLICT_POLICY.allowAutoResolve=false and enables SAFE_THREE_WAY_MERGE_ENABLED', () => {
    expect(CONFLICT_POLICY.allowAutoResolve).toBe(false);
    expect(CONFLICT_POLICY.allowMerge).toBe(false);
    expect(SAFE_THREE_WAY_MERGE_ENABLED).toBe(true);
  });

  it('merges disjoint edits, keeps overlapping conflicts with conflictingFields, skips audit_log, and is a no-op on second sweep', async () => {
    // 1. Disjoint edits on party -> auto-merged
    await createRealConflict(
      localDB,
      remoteDB,
      'party:PTY-MERGE',
      {
        id: 'PTY-MERGE',
        docType: 'party',
        name: 'Meena Traders',
        phone: '9000000001',
        email: 'old@meena.test',
        updatedAt: '2026-12-01T10:00:00.000Z',
      },
      { phone: '9000000002', updatedAt: '2026-12-02T10:00:00.000Z' },
      { email: 'new@meena.test', updatedAt: '2026-12-03T10:00:00.000Z' }
    );

    // 2. Overlapping edit on item.salePrice (plus disjoint category edit) -> kept for review
    await createRealConflict(
      localDB,
      remoteDB,
      'item:ITM-OVERLAP',
      {
        id: 'ITM-OVERLAP',
        docType: 'item',
        name: 'Widget',
        salePrice: 100,
        category: 'Old',
        updatedAt: '2026-12-01T10:00:00.000Z',
      },
      { salePrice: 120, category: 'Retail', updatedAt: '2026-12-02T10:00:00.000Z' },
      { salePrice: 130, updatedAt: '2026-12-03T10:00:00.000Z' }
    );

    // 3. Disjoint edits on audit_log -> NEVER merged
    await createRealConflict(
      localDB,
      remoteDB,
      'audit_log:AUD-1',
      {
        id: 'AUD-1',
        docType: 'audit_log',
        action: 'CREATE',
        summary: 'init',
        actor: 'sys',
      },
      { summary: 'local edit' },
      { actor: 'remote' }
    );

    const conflicts1 = await pouchService.refreshConflicts();
    const state1 = pouchService.getSyncState();
    expect(state1.autoMergedConflicts).toBe(1);
    expect(conflicts1).toHaveLength(2);

    const mergedDoc = (await localDB.get('party:PTY-MERGE', {
      conflicts: true,
    })) as unknown as Record<string, unknown>;
    expect(mergedDoc._conflicts).toBeUndefined();
    expect(mergedDoc.phone).toBe('9000000002');
    expect(mergedDoc.email).toBe('new@meena.test');
    expect(mergedDoc.updatedAt).toBe('2026-12-03T10:00:00.000Z');

    const itemConflict = conflicts1.find((c) => c.docId === 'item:ITM-OVERLAP');
    expect(itemConflict).toBeDefined();
    expect(itemConflict!.conflictingFields).toEqual(['salePrice']);

    const auditConflict = conflicts1.find((c) => c.docId === 'audit_log:AUD-1');
    expect(auditConflict).toBeDefined();

    // Second sweep is a no-op
    const conflicts2 = await pouchService.refreshConflicts();
    expect(pouchService.getSyncState().autoMergedConflicts).toBe(1);
    expect(conflicts2).toHaveLength(2);
  });

  it('keeps conflict for manual review when no common ancestor exists', async () => {
    await localDB.put({ _id: 'party:PTY-NO-ANC', id: 'PTY-NO-ANC', name: 'Local', phone: '1' });
    await remoteDB.put({ _id: 'party:PTY-NO-ANC', id: 'PTY-NO-ANC', name: 'Local', email: 'a@b' });
    await PouchDB.replicate(remoteDB, localDB);

    const conflicts = await pouchService.refreshConflicts();
    expect(pouchService.getSyncState().autoMergedConflicts).toBe(0);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].docId).toBe('party:PTY-NO-ANC');
  });

  it('never merges tombstoned or deleted docs', async () => {
    await createRealConflict(
      localDB,
      remoteDB,
      'tombstone:party:PTY-DEL',
      {
        id: 'PTY-DEL',
        docType: 'tombstone',
        targetType: 'party',
        targetId: 'PTY-DEL',
        deletedAt: '2026-12-01T10:00:00.000Z',
        noteA: 'a',
        noteB: 'b',
      },
      { noteA: 'a2' },
      { noteB: 'b2' }
    );

    const conflicts = await pouchService.refreshConflicts();
    expect(pouchService.getSyncState().autoMergedConflicts).toBe(0);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].docType).toBe('tombstone');
  });
});

describe('DataSyncTab safe merge & grouped conflict UI', () => {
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

  it('displays autoMergedConflicts next to autoResolvedConflicts, groups by docType with counts, and renders conflictingFields badges without bulk actions', async () => {
    const conflicts: SyncConflict[] = [
      {
        id: 'party:P1#2-b',
        docId: 'party:P1',
        docType: 'party',
        entityId: 'P1',
        winningRev: '2-a',
        conflictingRev: '2-b',
        winningDoc: { id: 'P1', name: 'Alpha', phone: '111' },
        conflictingDoc: { id: 'P1', name: 'Beta', phone: '111' },
        conflictingFields: ['name'],
        detectedAt: '2026-12-03T10:00:00.000Z',
      },
      {
        id: 'party:P2#2-b',
        docId: 'party:P2',
        docType: 'party',
        entityId: 'P2',
        winningRev: '2-a',
        conflictingRev: '2-b',
        winningDoc: { id: 'P2', phone: '222' },
        conflictingDoc: { id: 'P2', phone: '333' },
        conflictingFields: ['phone'],
        detectedAt: '2026-12-03T10:00:00.000Z',
      },
      {
        id: 'invoice:INV-1#2-b',
        docId: 'invoice:INV-1',
        docType: 'invoice',
        entityId: 'INV-1',
        winningRev: '2-a',
        conflictingRev: '2-b',
        winningDoc: { id: 'INV-1', grandTotal: 100 },
        conflictingDoc: { id: 'INV-1', grandTotal: 200 },
        conflictingFields: ['grandTotal'],
        detectedAt: '2026-12-03T10:00:00.000Z',
      },
    ];

    const syncState: PouchSyncState = {
      status: 'synced',
      remoteUrl: '',
      pendingChanges: 0,
      conflicts,
      conflictsCount: conflicts.length,
      autoResolvedConflicts: 2,
      autoMergedConflicts: 4,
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

    expect(
      container.querySelector('[data-testid="conflict-autocleared-note"]')?.textContent
    ).toContain('2 duplicate revisions');
    expect(
      container.querySelector('[data-testid="conflict-automerged-note"]')?.textContent
    ).toContain('4 non-overlapping conflicts safely merged');

    expect(container.querySelector('[data-testid="conflict-group-count-party"]')?.textContent).toBe('2');
    expect(
      container.querySelector('[data-testid="conflict-group-count-invoice"]')?.textContent
    ).toBe('1');

    expect(container.querySelector('[data-testid="conflict-fields-party:P1"]')?.textContent).toContain('name');
    expect(
      container.querySelector('[data-testid="conflict-fields-invoice:INV-1"]')?.textContent
    ).toContain('grandTotal');

    const buttonTexts = Array.from(container.querySelectorAll('button')).map((b) =>
      (b.textContent || '').toLowerCase()
    );
    expect(
      buttonTexts.some(
        (t) => t.includes('merge all') || t.includes('resolve all') || t.includes('keep all')
      )
    ).toBe(false);
  });
});
