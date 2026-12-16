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
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'localStorage', {
    value: testStorage,
    writable: true,
    configurable: true,
  });
}

import { db } from '../services/db.ts';
import { STORAGE_KEYS } from '../services/db/storageEngine.ts';
import { pouch, POUCH_PERSIST_KEYS } from '../services/pouchdb.ts';
import { auditTrail, AuditRecord } from '../services/auditTrail.ts';
import { computeBackupChecksum, validateBackupBundle } from '../core/backup/backupEngine.ts';
import { readQueue, clearWriteQueue } from '../services/db/writeQueue.ts';
import { LoanAccount, LoanTransaction } from '../models/loan.ts';

const TOLERANT = { probeMs: 5000, closeMs: 3000, destroyMs: 3000, restoreMs: 3000 };

describe('Sprint 2 — Data Safety (U8, U9, U10, U11, U12)', () => {
  beforeEach(() => {
    testStorage.clear();
    db.clearMemoryCache();
    clearWriteQueue((pouch as any).activeDbName);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('U9 — Backups carry loans, loanTransactions, units, and full audit trail', () => {
    it('exports loans, loanTransactions, and custom units with accurate counts and restores them in REPLACE mode', async () => {
      const sampleLoan: LoanAccount = {
        id: 'loan-u9-1',
        lenderName: 'Ravi Traders',
        accountNumber: 'LN-001',
        loanType: 'TERM_LOAN',
        sanctionAmount: 50000,
        disbursedDate: '2026-11-01',
        interestRateAnnual: 12,
        tenorMonths: 12,
        currentPrincipalOutstanding: 40000,
        status: 'ACTIVE',
        createdAt: '2026-11-01T10:00:00.000Z',
        updatedAt: '2026-11-01T10:00:00.000Z',
      };

      const sampleLoanTxn: LoanTransaction = {
        id: 'ltxn-u9-1',
        loanId: 'loan-u9-1',
        date: '2026-11-15',
        type: 'EMI_PAYMENT',
        principalPaid: 10000,
        interestPaid: 0,
        totalAmount: 10000,
        remainingPrincipal: 40000,
        paymentMode: 'BANK',
        createdAt: '2026-11-15T10:00:00.000Z',
      };

      db.set(STORAGE_KEYS.LOANS, [sampleLoan]);
      db.set(STORAGE_KEYS.LOAN_TXNS, [sampleLoanTxn]);
      db.addUnit('TIN', 'Tins');

      const bundle = db.createDatabaseBackup();

      expect(bundle.data.loans).toHaveLength(1);
      expect(bundle.data.loans![0].id).toBe('loan-u9-1');
      expect(bundle.counts.loans).toBe(1);

      expect(bundle.data.loanTransactions).toHaveLength(1);
      expect(bundle.data.loanTransactions![0].id).toBe('ltxn-u9-1');
      expect(bundle.counts.loanTransactions).toBe(1);

      expect(bundle.data.units).toBeDefined();
      expect(bundle.data.units!.some((u) => u.code === 'TIN' && u.kind === 'CUSTOM')).toBe(true);
      expect(bundle.counts.units).toBe(bundle.data.units!.length);

      // Clear store and REPLACE-restore
      testStorage.clear();
      db.clearMemoryCache();
      expect(db.getLoans()).toHaveLength(0);
      expect(db.getLoanTransactions()).toHaveLength(0);

      const res = await db.restoreDatabaseBackup(bundle, 'REPLACE');
      expect(res.success).toBe(true);
      expect(res.restoredCounts.loans).toBe(1);
      expect(res.restoredCounts.loanTransactions).toBe(1);
      expect(res.restoredCounts.units).toBe(bundle.data.units!.length);

      expect(db.getLoans().map((l) => l.id)).toEqual(['loan-u9-1']);
      expect(db.getLoanTransactions().map((t) => t.id)).toEqual(['ltxn-u9-1']);
      expect(db.getUnits().some((u) => u.code === 'TIN' && u.label === 'Tins')).toBe(true);
    });

    it('validates older backup bundles that omit loans, loanTransactions, and units', () => {
      const bundle = db.createDatabaseBackup();
      delete bundle.data.loans;
      delete bundle.data.loanTransactions;
      delete bundle.data.units;
      delete bundle.counts.loans;
      delete bundle.counts.loanTransactions;
      delete bundle.counts.units;
      bundle.checksum = computeBackupChecksum(bundle.data);

      const validation = validateBackupBundle(bundle);
      expect(validation.isValid).toBe(true);
    });

    it('includes full audit trail beyond in-memory window in createDatabaseBackupAsync()', async () => {
      const historicalRecord: AuditRecord = {
        id: 'audit-old-1',
        sequence: 1,
        epoch: 1,
        timestamp: '2025-01-01T00:00:00.000Z',
        userId: 'USR-1',
        userName: 'Owner',
        userRole: 'OWNER',
        actionType: 'INVOICE_CREATE',
        documentId: 'inv-old',
        documentType: 'INVOICE',
        summary: 'Historical invoice',
        previousHash: 'GENESIS',
        recordHash: 'abc123',
      };
      const recentRecord: AuditRecord = {
        ...historicalRecord,
        id: 'audit-recent-2',
        sequence: 2,
        timestamp: '2026-12-01T00:00:00.000Z',
        documentId: 'inv-recent',
        summary: 'Recent invoice',
        previousHash: 'abc123',
        recordHash: 'def456',
      };

      vi.spyOn(auditTrail, 'getRecordsSync').mockReturnValue([recentRecord]);
      const getAuditTrailSpy = vi
        .spyOn(auditTrail, 'getAuditTrail')
        .mockResolvedValue([historicalRecord, recentRecord]);

      const syncBundle = db.createDatabaseBackup();
      expect(syncBundle.counts.auditLogs).toBe(1);

      const asyncBundle = await db.createDatabaseBackupAsync();
      expect(getAuditTrailSpy).toHaveBeenCalledTimes(1);
      expect(asyncBundle.counts.auditLogs).toBe(2);
      expect((asyncBundle.data.auditLogs as AuditRecord[]).map((r) => r.id)).toEqual([
        'audit-old-1',
        'audit-recent-2',
      ]);
    });
  });

  describe('U8 — Redact CouchDB credentials, never auto-start sync, require checksum', () => {
    it('redacts embedded syncRemoteUrl credentials on export and never calls startSync on restore', async () => {
      vi.spyOn(pouch, 'getStoredRemoteUrl').mockReturnValue(
        'https://couchadmin:SuperSecretPass99@couch.example.com:6984/vyapar_prod'
      );
      const startSyncSpy = vi.spyOn(pouch, 'startSync').mockResolvedValue();

      const { bundle, jsonStr } = db.serializeDatabaseBackup();
      expect(bundle.data.syncRemoteUrl).toBe('https://***:***@couch.example.com:6984/vyapar_prod');
      expect(jsonStr).not.toContain('SuperSecretPass99');
      expect(jsonStr).not.toContain('couchadmin');

      const res = await db.restoreDatabaseBackup(bundle, 'REPLACE');
      expect(res.success).toBe(true);
      expect(startSyncSpy).not.toHaveBeenCalled();
    });

    it('rejects a backup bundle with an empty or missing checksum and accepts a valid checksum', () => {
      const validBundle = db.createDatabaseBackup();
      expect(validateBackupBundle(validBundle).isValid).toBe(true);

      const emptyChecksumBundle = { ...validBundle, checksum: '' };
      const emptyRes = validateBackupBundle(emptyChecksumBundle);
      expect(emptyRes.isValid).toBe(false);
      expect(emptyRes.error).toMatch(/checksum/i);

      const missingChecksumBundle = { ...validBundle } as any;
      delete missingChecksumBundle.checksum;
      const missingRes = validateBackupBundle(missingChecksumBundle);
      expect(missingRes.isValid).toBe(false);
      expect(missingRes.error).toMatch(/checksum/i);
    });
  });

  describe('U11 — 409 during delete must retry and never leave a live doc beside a tombstone', () => {
    it('retries localDB.remove on a single 409, removes the document, and leaves a single tombstone', async () => {
      await pouch.putDoc('item', { id: 'u11-retry', name: 'Retry Item' });
      const svc = pouch as any;
      const origRemove = svc.localDB.remove.bind(svc.localDB);
      let failedOnce = false;

      vi.spyOn(svc.localDB, 'remove').mockImplementation(async (doc: any) => {
        if (!failedOnce) {
          failedOnce = true;
          const err: any = new Error('Document update conflict');
          err.status = 409;
          err.name = 'conflict';
          throw err;
        }
        return origRemove(doc);
      });

      await pouch.deleteDoc('item', 'u11-retry');

      await expect(svc.localDB.get('item:u11-retry')).rejects.toMatchObject({ status: 404 });

      const allTombstones = await svc.localDB.allDocs({
        startkey: 'tombstone:item:u11-retry',
        endkey: 'tombstone:item:u11-retry\ufff0',
      });
      expect(allTombstones.rows).toHaveLength(1);
      expect(readQueue(svc.activeDbName).filter((q) => q.id === 'u11-retry')).toHaveLength(0);
    });

    it('enqueues a DELETE retry in writeQueue when localDB.remove permanently throws 409', async () => {
      await pouch.putDoc('item', { id: 'u11-perm', name: 'Permanent Conflict Item' });
      const svc = pouch as any;

      vi.spyOn(svc.localDB, 'remove').mockImplementation(async () => {
        const err: any = new Error('Document update conflict');
        err.status = 409;
        err.name = 'conflict';
        throw err;
      });

      await expect(pouch.deleteDoc('item', 'u11-perm')).rejects.toMatchObject({ status: 409 });

      const queued = readQueue(svc.activeDbName);
      expect(queued.some((q) => q.op === 'DELETE' && q.type === 'item' && q.id === 'u11-perm')).toBe(true);
    });
  });

  describe('U10 — repairLocalDatabase restarts replication when stored URL exists', () => {
    it('calls startSync once and reports syncing when a stored remote URL exists', async () => {
      const remoteUrl = 'https://user:pass@couch.example.com/db_test';
      testStorage.setItem(POUCH_PERSIST_KEYS.SYNC_REMOTE_URL, remoteUrl);
      testStorage.removeItem(POUCH_PERSIST_KEYS.DEMO_MODE);

      vi.spyOn(pouch, 'shouldSync').mockReturnValue(true);
      const startSyncSpy = vi.spyOn(pouch, 'startSync').mockResolvedValue();
      const statuses: string[] = [];
      const unsub = pouch.subscribeSync((st) => statuses.push(st.status));

      const result = await pouch.repairLocalDatabase(TOLERANT);
      unsub();

      expect(result.ok).toBe(true);
      expect(startSyncSpy).toHaveBeenCalledTimes(1);
      expect(startSyncSpy).toHaveBeenCalledWith(remoteUrl);
      expect(statuses).toContain('syncing');
    });

    it('reports offline and does not call startSync when no stored remote URL exists', async () => {
      testStorage.removeItem(POUCH_PERSIST_KEYS.SYNC_REMOTE_URL);
      testStorage.removeItem(POUCH_PERSIST_KEYS.DEMO_MODE);

      const startSyncSpy = vi.spyOn(pouch, 'startSync').mockResolvedValue();
      const statuses: string[] = [];
      const unsub = pouch.subscribeSync((st) => statuses.push(st.status));

      const result = await pouch.repairLocalDatabase(TOLERANT);
      unsub();

      expect(result.ok).toBe(true);
      expect(startSyncSpy).not.toHaveBeenCalled();
      expect(statuses[statuses.length - 1]).toBe('offline');
    });
  });

  describe('U12 — Payroll keys are cleared on database switch', () => {
    it('clears EMPLOYEES, EMPLOYEE_ATTENDANCE, EMPLOYEE_LEDGER, and SALARY_PAYMENTS in clearSyncedDataKeys()', () => {
      testStorage.setItem(STORAGE_KEYS.EMPLOYEES, JSON.stringify([{ id: 'emp-1', name: 'Asha' }]));
      testStorage.setItem(STORAGE_KEYS.EMPLOYEE_ATTENDANCE, JSON.stringify([{ id: 'att-1' }]));
      testStorage.setItem(STORAGE_KEYS.EMPLOYEE_LEDGER, JSON.stringify([{ id: 'led-1' }]));
      testStorage.setItem(STORAGE_KEYS.SALARY_PAYMENTS, JSON.stringify([{ id: 'sal-1' }]));

      db.clearSyncedDataKeys();

      expect(testStorage.getItem(STORAGE_KEYS.EMPLOYEES)).toBeNull();
      expect(testStorage.getItem(STORAGE_KEYS.EMPLOYEE_ATTENDANCE)).toBeNull();
      expect(testStorage.getItem(STORAGE_KEYS.EMPLOYEE_LEDGER)).toBeNull();
      expect(testStorage.getItem(STORAGE_KEYS.SALARY_PAYMENTS)).toBeNull();
    });
  });
});
