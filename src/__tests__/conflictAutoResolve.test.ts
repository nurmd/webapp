import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import PouchDB from 'pouchdb-browser';
import { PouchService, SyncConflict } from '../services/pouchdb.ts';
import {
  CONFLICT_POLICY,
  REDUNDANT_CONFLICT_AUTO_CLEAR,
} from '../services/conflictPolicy.ts';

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

  const localCurrent = await localDB.get(docId);
  await localDB.put({ ...localCurrent, ...localPatch, _rev: initial.rev });

  const remoteCurrent = await remoteDB.get(docId);
  await remoteDB.put({ ...remoteCurrent, ...remotePatch, _rev: remoteCurrent._rev });

  // Two-way replication creates a real _conflicts branch on localDB
  await PouchDB.replicate(remoteDB, localDB);
  await PouchDB.replicate(localDB, remoteDB);
}

describe('Redundant Conflict Auto-Clear (conflictAutoResolve.test.ts)', () => {
  let localDbName: string;
  let remoteDbName: string;
  let localDB: PouchDB.Database;
  let remoteDB: PouchDB.Database;
  let pouchService: PouchService;

  beforeEach(() => {
    localDbName = 'conf_auto_loc_' + Math.random().toString(36).slice(2);
    remoteDbName = 'conf_auto_rem_' + Math.random().toString(36).slice(2);

    localDB = new PouchDB(localDbName);
    remoteDB = new PouchDB(remoteDbName);

    pouchService = new PouchService();
    if ((pouchService as unknown as { writeQueueTimer: ReturnType<typeof setTimeout> | null }).writeQueueTimer) {
      clearTimeout(
        (pouchService as unknown as { writeQueueTimer: ReturnType<typeof setTimeout> | null }).writeQueueTimer!
      );
      (pouchService as unknown as { writeQueueTimer: ReturnType<typeof setTimeout> | null }).writeQueueTimer = null;
    }
    (pouchService as unknown as { isDrainingWriteQueue: boolean }).isDrainingWriteQueue = false;
    (pouchService as unknown as { localDB: PouchDB.Database }).localDB = localDB;
    (pouchService as unknown as { explicitConflicts: Map<string, SyncConflict> }).explicitConflicts.clear();
  });

  afterEach(async () => {
    if ((pouchService as unknown as { writeQueueTimer: ReturnType<typeof setTimeout> | null }).writeQueueTimer) {
      clearTimeout(
        (pouchService as unknown as { writeQueueTimer: ReturnType<typeof setTimeout> | null }).writeQueueTimer!
      );
      (pouchService as unknown as { writeQueueTimer: ReturnType<typeof setTimeout> | null }).writeQueueTimer = null;
    }
    try {
      await localDB.destroy();
    } catch {}
    try {
      await remoteDB.destroy();
    } catch {}
  });

  it('keeps CONFLICT_POLICY.allowAutoResolve false while enabling REDUNDANT_CONFLICT_AUTO_CLEAR', () => {
    expect(CONFLICT_POLICY.allowAutoResolve).toBe(false);
    expect(REDUNDANT_CONFLICT_AUTO_CLEAR).toBe(true);
  });

  it('purges timestamp-only conflict (updatedAt/syncedAt), clears _conflicts, and preserves business fields', async () => {
    await createRealConflict(
      localDB,
      remoteDB,
      'party:PTY-MEENA',
      {
        id: 'PTY-MEENA',
        docType: 'party',
        name: 'Meena',
        phone: '9876543210',
        type: 'CUSTOMER',
        currentBalance: 1200,
        updatedAt: '2026-12-06T10:00:00.000Z',
        syncedAt: '2026-12-06T10:00:00.000Z',
      },
      {
        updatedAt: '2026-12-06T10:59:01.000Z',
        syncedAt: '2026-12-06T10:59:01.000Z',
      },
      {
        updatedAt: '2026-12-06T10:59:02.000Z',
        syncedAt: '2026-12-06T10:59:02.000Z',
      }
    );

    const beforeDoc = (await localDB.get('party:PTY-MEENA', { conflicts: true })) as any;
    expect(beforeDoc._conflicts?.length).toBe(1);

    const purged = await pouchService.purgeRedundantConflicts();
    expect(purged).toBe(1);

    const afterDoc = (await localDB.get('party:PTY-MEENA', { conflicts: true })) as any;
    expect(afterDoc._conflicts).toBeUndefined();
    expect(afterDoc.name).toBe('Meena');
    expect(afterDoc.phone).toBe('9876543210');
    expect(afterDoc.currentBalance).toBe(1200);
  });

  it('purges balance-only conflict (currentBalance + updatedAt)', async () => {
    await createRealConflict(
      localDB,
      remoteDB,
      'party:PTY-BAL',
      {
        id: 'PTY-BAL',
        docType: 'party',
        name: 'Raju Traders',
        phone: '9998887776',
        type: 'CUSTOMER',
        currentBalance: 500,
        updatedAt: '2026-12-06T10:00:00.000Z',
      },
      {
        currentBalance: 500,
        updatedAt: '2026-12-06T10:59:01.000Z',
      },
      {
        currentBalance: 750,
        updatedAt: '2026-12-06T10:59:02.000Z',
      }
    );

    const purged = await pouchService.purgeRedundantConflicts();
    expect(purged).toBe(1);

    const afterDoc = (await localDB.get('party:PTY-BAL', { conflicts: true })) as any;
    expect(afterDoc._conflicts).toBeUndefined();
    expect(afterDoc.name).toBe('Raju Traders');
  });

  it('does NOT purge real business divergence (name/phone) and getConflicts() still returns it', async () => {
    await createRealConflict(
      localDB,
      remoteDB,
      'party:PTY-REAL',
      {
        id: 'PTY-REAL',
        docType: 'party',
        name: 'Original Name',
        phone: '9000000001',
        type: 'CUSTOMER',
        updatedAt: '2026-12-06T10:00:00.000Z',
      },
      {
        name: 'Branch A Name',
        phone: '9000000001',
        updatedAt: '2026-12-06T10:59:01.000Z',
      },
      {
        name: 'Branch B Name',
        phone: '9000000002',
        updatedAt: '2026-12-06T10:59:02.000Z',
      }
    );

    const purged = await pouchService.purgeRedundantConflicts();
    expect(purged).toBe(0);

    const conflicts = await pouchService.getConflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].docId).toBe('party:PTY-REAL');
  });

  it('refreshConflicts() reports autoResolvedConflicts and an empty queue when only redundant conflicts existed', async () => {
    await createRealConflict(
      localDB,
      remoteDB,
      'party:PTY-REFRESH',
      {
        id: 'PTY-REFRESH',
        docType: 'party',
        name: 'Kiran Store',
        phone: '9111222333',
        type: 'CUSTOMER',
        updatedAt: '2026-12-06T10:00:00.000Z',
        syncedAt: '2026-12-06T10:00:00.000Z',
      },
      {
        updatedAt: '2026-12-06T10:59:01.000Z',
        syncedAt: '2026-12-06T10:59:01.000Z',
      },
      {
        updatedAt: '2026-12-06T10:59:05.000Z',
        syncedAt: '2026-12-06T10:59:05.000Z',
      }
    );

    const conflicts = await pouchService.refreshConflicts();
    expect(conflicts).toEqual([]);

    const state = pouchService.getSyncState();
    expect(state.conflictsCount).toBe(0);
    expect(state.conflicts).toEqual([]);
    expect(state.autoResolvedConflicts).toBe(1);
  });

  it('drops derived-only entry added via addExplicitConflict()', async () => {
    pouchService.addExplicitConflict({
      id: 'party:PTY-EXP#2-abc',
      docId: 'party:PTY-EXP',
      docType: 'party',
      entityId: 'PTY-EXP',
      winningRev: '2-win',
      conflictingRev: '2-abc',
      winningDoc: {
        id: 'PTY-EXP',
        name: 'Explicit Party',
        updatedAt: '2026-12-06T10:00:00.000Z',
        syncedAt: '2026-12-06T10:00:00.000Z',
      },
      conflictingDoc: {
        id: 'PTY-EXP',
        name: 'Explicit Party',
        updatedAt: '2026-12-06T10:01:00.000Z',
        syncedAt: '2026-12-06T10:01:00.000Z',
      },
      detectedAt: '2026-12-06T10:02:00.000Z',
    });

    const conflicts = await pouchService.refreshConflicts();
    expect(conflicts).toEqual([]);
    expect(pouchService.getSyncState().autoResolvedConflicts).toBeGreaterThanOrEqual(1);
  });

  it('purges conflict differing ONLY in syncedAt (identical updatedAt & business fields) while keeping name-diff conflict', async () => {
    await createRealConflict(
      localDB,
      remoteDB,
      'party:PTY-SYNCED-ONLY',
      {
        id: 'PTY-SYNCED-ONLY',
        docType: 'party',
        name: 'Synced Only Party',
        phone: '9888777666',
        type: 'CUSTOMER',
        currentBalance: 300,
        updatedAt: '2026-12-06T10:00:00.000Z',
        syncedAt: '2026-12-06T10:00:00.000Z',
      },
      {
        syncedAt: '2026-12-06T10:59:01.000Z',
      },
      {
        syncedAt: '2026-12-06T10:59:09.000Z',
      }
    );

    await createRealConflict(
      localDB,
      remoteDB,
      'party:PTY-NAME-DIFF',
      {
        id: 'PTY-NAME-DIFF',
        docType: 'party',
        name: 'Name One',
        phone: '9777666555',
        type: 'CUSTOMER',
        updatedAt: '2026-12-06T10:00:00.000Z',
      },
      {
        name: 'Name Alpha',
      },
      {
        name: 'Name Beta',
      }
    );

    const purged = await pouchService.purgeRedundantConflicts();
    expect(purged).toBe(1);

    const syncedOnlyAfter = (await localDB.get('party:PTY-SYNCED-ONLY', { conflicts: true })) as any;
    expect(syncedOnlyAfter._conflicts).toBeUndefined();
    expect(syncedOnlyAfter.name).toBe('Synced Only Party');

    const conflicts = await pouchService.getConflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].docId).toBe('party:PTY-NAME-DIFF');
  });
});
