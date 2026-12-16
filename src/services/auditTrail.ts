/**
 * MCA-Compliant Immutable Audit Trail Service (Rule 3(1) Companies Rules, 2014)
 *
 * Implements an append-only, tamper-evident audit logging system:
 * - Deterministic RFC 8785 canonical JSON serialization
 * - SHA-256 cryptographic hash chaining with 64-zero genesis anchor
 * - FIFO Promise mutex queue for race-condition-free concurrent mutations
 * - In-memory cache with PouchDB IndexedDB persistence (doc type 'audit_log')
 * - 3-stage chain integrity validation (sequence contiguity, hash link, payload parity)
 * - Strict immutability protection (rejects/throws on any update or deletion attempt)
 */

import { pouch } from './pouchdb.ts';
import { rbac, UserRole } from './rbac.ts';
import { sha256Hex } from '../core/utils/crypto.ts';
import { getAuditRetentionPolicy, selectRetainedWindow } from './auditRetention.ts';

export type AuditActionType =
  | 'INVOICE_CREATE'
  | 'INVOICE_UPDATE'
  | 'INVOICE_DELETE'
  | 'INVOICE_CANCEL'
  | 'PURCHASE_CREATE'
  | 'PURCHASE_UPDATE'
  | 'PURCHASE_DELETE'
  | 'PAYMENT_RECORD'
  | 'STOCK_ADJUSTMENT'
  | 'VOUCHER_CREATE'
  | 'VOUCHER_DELETE'
  | 'SETTINGS_UPDATE'
  | 'PARTY_CREATE'
  | 'PARTY_UPDATE'
  | 'PARTY_DELETE'
  | 'OPENING_BALANCE_CLEAR'
  | 'ITEM_CREATE'
  | 'ITEM_UPDATE'
  | 'ITEM_DELETE'
  | 'RETURN_LINK'
  | 'RETURN_UNLINK'
  | 'EMPLOYEE_CREATE'
  | 'EMPLOYEE_UPDATE'
  | 'EMPLOYEE_DELETE'
  | 'ATTENDANCE_MARK'
  | 'EMPLOYEE_ADVANCE_RECORD'
  | 'SALARY_PAYMENT_RECORD'
  | 'LOAN_CREATE'
  | 'LOAN_UPDATE'
  | 'LOAN_DELETE'
  | 'LOAN_TXN_CREATE'
  | 'LOAN_TXN_UPDATE'
  | 'LOAN_TXN_DELETE'
  | 'EXPENSE_CREATE'
  | 'EXPENSE_UPDATE'
  | 'EXPENSE_DELETE'
  | 'BANK_ACCOUNT_CREATE'
  | 'BANK_ACCOUNT_UPDATE'
  | 'BANK_ACCOUNT_DELETE'
  | 'CASH_BANK_TXN_CREATE'
  | 'CASH_BANK_TXN_UPDATE'
  | 'CASH_BANK_TXN_DELETE';

export type AuditDocumentType =
  | 'INVOICE'
  | 'PURCHASE'
  | 'PAYMENT'
  | 'ITEM'
  | 'VOUCHER'
  | 'SETTINGS'
  | 'PARTY'
  | 'EMPLOYEE'
  | 'ATTENDANCE'
  | 'SALARY_PAYMENT'
  | 'LOAN'
  | 'LOAN_TXN'
  | 'EXPENSE'
  | 'BANK_ACCOUNT'
  | 'CASH_BANK_TXN';

export interface AuditRecord {
  id: string; // "audit_" + timestamp + "_" + randomHex
  sequence: number; // sequential increment (1, 2, 3...)
  epoch?: number; // Audit epoch (omitted/1 = Legacy archive, 2 = Current epoch)
  timestamp: string; // ISO 8601 UTC
  userId: string;
  userName: string;
  userRole: UserRole;
  actionType: AuditActionType;
  documentId: string;
  documentType: AuditDocumentType;
  previousSnapshot?: Record<string, any>;
  newSnapshot?: Record<string, any>;
  summary: string;
  previousHash: string; // 64-char lowercase hex SHA-256 of previous record
  recordHash: string; // 64-char lowercase hex SHA-256 of preimage
}

export interface AuditVerificationResult {
  valid: boolean;
  totalRecords: number;
  corruptedRecordId?: string;
  brokenSequence?: number;
  expectedHash?: string;
  actualHash?: string;
  reason?: string;
}

export type AuditEpochScope = 'CURRENT' | 'LEGACY' | 'ALL';

export interface AuditTrailFilter {
  startDate?: string;
  endDate?: string;
  userId?: string;
  actionType?: AuditActionType;
  documentId?: string;
  documentType?: AuditDocumentType;
  searchTerm?: string;
  sortDirection?: 'asc' | 'desc';
  epochScope?: AuditEpochScope;
  epoch?: number;
  afterSequence?: number;
  beforeSequence?: number;
  limit?: number;
  offset?: number;
}

export const GENESIS_PREVIOUS_HASH = '0'.repeat(64);
export const LEGACY_AUDIT_EPOCH = 1;
export const CURRENT_AUDIT_EPOCH = 2;

export function isLegacyRecord(record: AuditRecord): boolean {
  return (record.epoch ?? LEGACY_AUDIT_EPOCH) === LEGACY_AUDIT_EPOCH;
}

export function isCurrentEpochRecord(record: AuditRecord): boolean {
  return record.epoch === CURRENT_AUDIT_EPOCH;
}
const STORAGE_KEY_AUDIT_LOGS = 'gst_audit_logs';

/**
 * Deterministic JSON serialization sorting object keys lexicographically
 * and standardizing null/undefined values.
 */
export function canonicalJson(val: any): string {
  if (val === null || val === undefined) {
    return 'null';
  }
  if (typeof val === 'number' || typeof val === 'boolean') {
    return JSON.stringify(val);
  }
  if (typeof val === 'string') {
    return JSON.stringify(val);
  }
  if (Array.isArray(val)) {
    const items = val.map((item) => canonicalJson(item));
    return `[${items.join(',')}]`;
  }
  if (typeof val === 'object') {
    const keys = Object.keys(val).sort();
    const pairs: string[] = [];
    for (const k of keys) {
      const v = val[k];
      if (v !== undefined) {
        pairs.push(`${JSON.stringify(k)}:${canonicalJson(v)}`);
      }
    }
    return `{${pairs.join(',')}}`;
  }
  return JSON.stringify(val);
}

/**
 * Constructs the canonical preimage string:
 * previousHash|sequence|timestamp|userId|userName|userRole|actionType|documentId|documentType|canonicalJson(previousSnapshot)|canonicalJson(newSnapshot)|summary
 */
export function buildPreimage(record: {
  previousHash: string;
  sequence: number;
  timestamp: string;
  userId: string;
  userName: string;
  userRole: string;
  actionType: string;
  documentId: string;
  documentType: string;
  previousSnapshot?: Record<string, any>;
  newSnapshot?: Record<string, any>;
  summary: string;
}): string {
  return [
    record.previousHash,
    String(record.sequence),
    record.timestamp,
    record.userId,
    record.userName,
    record.userRole,
    record.actionType,
    record.documentId,
    record.documentType,
    canonicalJson(record.previousSnapshot ?? null),
    canonicalJson(record.newSnapshot ?? null),
    record.summary,
  ].join('|');
}

/**
 * Compute SHA-256 digest returning a 64-character lowercase hex string.
 * Uses Web Crypto API with pure-JS fallback for non-secure environments.
 */
export async function computeSha256Hex(data: string): Promise<string> {
  return sha256Hex(data);
}

/**
 * Computes recordHash over the canonical record preimage.
 */
export async function computeRecordHash(record: {
  previousHash: string;
  sequence: number;
  timestamp: string;
  userId: string;
  userName: string;
  userRole: string;
  actionType: string;
  documentId: string;
  documentType: string;
  previousSnapshot?: Record<string, any>;
  newSnapshot?: Record<string, any>;
  summary: string;
}): Promise<string> {
  const preimage = buildPreimage(record);
  return computeSha256Hex(preimage);
}

export type AuditLogInput = Omit<AuditRecord, 'id' | 'sequence' | 'previousHash' | 'recordHash' | 'timestamp'> & {
  timestamp?: string;
};

export class AuditTrailService {
  private records: AuditRecord[] = [];
  private loaded: boolean = false;
  private appendQueue: Promise<any> = Promise.resolve();
  private truncatedCount: number = 0;
  private chainAnchor: { sequence: number; recordHash: string } | null = null;

  constructor() {
    this.reclaimLegacyLocalStorage();
  }

  /**
   * Reclaims browser quota by clearing gst_audit_logs from localStorage.
   * If any legacy records exist, loads them into memory and persists them to PouchDB.
   */
  private reclaimLegacyLocalStorage(): void {
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(STORAGE_KEY_AUDIT_LOGS);
        if (raw !== null) {
          try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0 && this.records.length === 0) {
              this.records = parsed.sort((a, b) => {
                const epochA = a.epoch ?? LEGACY_AUDIT_EPOCH;
                const epochB = b.epoch ?? LEGACY_AUDIT_EPOCH;
                if (epochA !== epochB) return epochA - epochB;
                return a.sequence - b.sequence;
              });
              parsed.forEach((rec) => {
                pouch.putDoc('audit_log', rec).catch(() => {});
              });
            }
          } catch (err) {
            console.warn('AuditTrailService: Failed to parse legacy localStorage logs', err);
          }
          localStorage.removeItem(STORAGE_KEY_AUDIT_LOGS);
        }
      } catch (e) {
        console.warn('AuditTrailService: Failed to reclaim legacy localStorage quota', e);
      }
    }
  }

  /**
   * Ensures storage is loaded and hydrated from memory or PouchDB IndexedDB.
   */
  public async ensureLoaded(): Promise<void> {
    this.reclaimLegacyLocalStorage();

    if (this.loaded && this.records.length > 0) return;

    try {
      const pouchDocs = await pouch.getAllDocs<AuditRecord>('audit_log');
      if (pouchDocs && pouchDocs.length > 0) {
        if (this.records.length === 0) {
          this.records = pouchDocs.sort((a, b) => {
            const epochA = a.epoch ?? LEGACY_AUDIT_EPOCH;
            const epochB = b.epoch ?? LEGACY_AUDIT_EPOCH;
            if (epochA !== epochB) return epochA - epochB;
            return a.sequence - b.sequence;
          });
        } else {
          const map = new Map<string, AuditRecord>();
          pouchDocs.forEach((r) => map.set(r.id, r));
          this.records.forEach((r) => map.set(r.id, r));
          this.records = Array.from(map.values()).sort((a, b) => {
            const epochA = a.epoch ?? LEGACY_AUDIT_EPOCH;
            const epochB = b.epoch ?? LEGACY_AUDIT_EPOCH;
            if (epochA !== epochB) return epochA - epochB;
            return a.sequence - b.sequence;
          });
        }
      }
    } catch (e) {
      // PouchDB unavailable or empty
    }

    const policy = getAuditRetentionPolicy();
    const { retained, evicted } = selectRetainedWindow(this.records, policy.maxInMemoryRecords);
    this.records = retained;
    this.truncatedCount = evicted.length;
    const lastEvicted = evicted.length > 0 ? evicted[evicted.length - 1] : null;
    this.chainAnchor = lastEvicted
      ? { sequence: lastEvicted.sequence, recordHash: lastEvicted.recordHash }
      : null;

    this.loaded = true;
  }

  /**
   * Returns full record list by hydrating all persisted records from PouchDB
   * when in-memory window has been capped/truncated.
   * Merges with in-memory records (memory wins). Never mutates this.records.
   */
  private async getFullRecords(): Promise<AuditRecord[]> {
    if (this.truncatedCount === 0) {
      return this.records;
    }
    try {
      const pouchDocs = await pouch.getAllDocs<AuditRecord>('audit_log');
      const map = new Map<string, AuditRecord>();
      if (Array.isArray(pouchDocs)) {
        pouchDocs.forEach((r) => {
          if (r && r.id) map.set(r.id, r);
        });
      }
      this.records.forEach((r) => {
        if (r && r.id) map.set(r.id, r);
      });
      return Array.from(map.values()).sort((a, b) => {
        const epochA = a.epoch ?? LEGACY_AUDIT_EPOCH;
        const epochB = b.epoch ?? LEGACY_AUDIT_EPOCH;
        if (epochA !== epochB) return epochA - epochB;
        return a.sequence - b.sequence;
      });
    } catch (e) {
      console.warn('AuditTrailService: Failed to load full records from PouchDB:', e);
      return this.records;
    }
  }

  /**
   * Synchronously returns a snapshot of in-memory audit records.
   */
  public getRecordsSync(): AuditRecord[] {
    return this.records.map((r) => ({ ...r }));
  }

  public getTruncatedCount(): number {
    return this.truncatedCount;
  }

  public getChainAnchor(): { sequence: number; recordHash: string } | null {
    return this.chainAnchor ? { ...this.chainAnchor } : null;
  }

  /**
   * Appends an event to the audit trail via serialized FIFO Promise mutex queue.
   */
  public async logEvent(
    entry: AuditLogInput
  ): Promise<AuditRecord> {
    const nextOp = this.appendQueue.then(async () => {
      await this.ensureLoaded();
      return this.internalAppendRecord(entry);
    });

    this.appendQueue = nextOp.catch((err) => {
      console.error('Audit trail queue execution error:', err);
    });

    return nextOp;
  }

  private async internalAppendRecord(
    entry: AuditLogInput
  ): Promise<AuditRecord> {
    let currentEpochRecords = this.records.filter(
      (r) => (r.epoch ?? LEGACY_AUDIT_EPOCH) === CURRENT_AUDIT_EPOCH
    );
    if (this.truncatedCount > 0 && currentEpochRecords.length === 0) {
      const full = await this.getFullRecords();
      currentEpochRecords = full.filter(
        (r) => (r.epoch ?? LEGACY_AUDIT_EPOCH) === CURRENT_AUDIT_EPOCH
      );
    }
    const totalCurrent = currentEpochRecords.length;
    const lastRecord = totalCurrent > 0 ? currentEpochRecords[totalCurrent - 1] : null;

    const sequence = lastRecord ? lastRecord.sequence + 1 : 1;
    const previousHash = lastRecord ? lastRecord.recordHash : GENESIS_PREVIOUS_HASH;
    const id = `audit_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
    const timestamp = entry.timestamp || new Date().toISOString();

    const recordData = {
      actionType: entry.actionType,
      documentId: entry.documentId,
      documentType: entry.documentType,
      newSnapshot: entry.newSnapshot,
      previousHash,
      previousSnapshot: entry.previousSnapshot,
      sequence,
      summary: entry.summary,
      timestamp,
      userId: entry.userId,
      userName: entry.userName,
      userRole: entry.userRole,
    };

    const recordHash = await computeRecordHash(recordData);

    const record: AuditRecord = {
      id,
      sequence,
      epoch: CURRENT_AUDIT_EPOCH,
      timestamp,
      userId: entry.userId,
      userName: entry.userName,
      userRole: entry.userRole,
      actionType: entry.actionType,
      documentId: entry.documentId,
      documentType: entry.documentType,
      previousSnapshot: entry.previousSnapshot,
      newSnapshot: entry.newSnapshot,
      summary: entry.summary,
      previousHash,
      recordHash,
    };

    this.records.push(record);

    const policy = getAuditRetentionPolicy();
    if (this.records.length > policy.maxInMemoryRecords) {
      const { retained, evicted } = selectRetainedWindow(this.records, policy.maxInMemoryRecords);
      this.records = retained;
      this.truncatedCount += evicted.length;
      const lastEvicted = evicted[evicted.length - 1];
      this.chainAnchor = { sequence: lastEvicted.sequence, recordHash: lastEvicted.recordHash };
    }

    // Keep in memory and persist directly to PouchDB IndexedDB
    try {
      await pouch.putDoc('audit_log', record);
    } catch (err) {
      console.error('AuditTrailService: PouchDB putDoc error:', err);
    }

    if (typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEY_AUDIT_LOGS) !== null) {
      localStorage.removeItem(STORAGE_KEY_AUDIT_LOGS);
    }

    return { ...record };
  }

  /**
   * Applies common filtering predicates across audit records.
   */
  private applyFilters(filter?: AuditTrailFilter, source: AuditRecord[] = this.records): AuditRecord[] {
    let result = [...source];

    if (filter) {
      if (filter.epochScope === 'CURRENT' || filter.epoch === CURRENT_AUDIT_EPOCH) {
        result = result.filter((r) => (r.epoch ?? LEGACY_AUDIT_EPOCH) === CURRENT_AUDIT_EPOCH);
      } else if (filter.epochScope === 'LEGACY' || filter.epoch === LEGACY_AUDIT_EPOCH) {
        result = result.filter((r) => (r.epoch ?? LEGACY_AUDIT_EPOCH) === LEGACY_AUDIT_EPOCH);
      }
      if (filter.afterSequence !== undefined) {
        result = result.filter((r) => r.sequence > filter.afterSequence!);
      }
      if (filter.beforeSequence !== undefined) {
        result = result.filter((r) => r.sequence < filter.beforeSequence!);
      }
      if (filter.startDate) {
        const s = filter.startDate.trim();
        result = result.filter((r) => {
          if (s.length === 10) {
            return r.timestamp.slice(0, 10) >= s;
          }
          return r.timestamp >= s;
        });
      }
      if (filter.endDate) {
        const e = filter.endDate.trim();
        result = result.filter((r) => {
          if (e.length === 10) {
            return r.timestamp.slice(0, 10) <= e;
          }
          return r.timestamp <= e;
        });
      }
      if (filter.userId) {
        const u = filter.userId.trim();
        result = result.filter((r) => r.userId === u);
      }
      if (filter.actionType) {
        result = result.filter((r) => r.actionType === filter.actionType);
      }
      if (filter.documentId) {
        const docId = filter.documentId.trim().toLowerCase();
        result = result.filter((r) => r.documentId.toLowerCase().includes(docId));
      }
      if (filter.documentType) {
        result = result.filter((r) => r.documentType === filter.documentType);
      }
      if (filter.searchTerm) {
        const q = filter.searchTerm.trim().toLowerCase();
        result = result.filter(
          (r) =>
            r.documentId.toLowerCase().includes(q) ||
            r.summary.toLowerCase().includes(q) ||
            r.userName.toLowerCase().includes(q) ||
            r.actionType.toLowerCase().includes(q) ||
            r.id.toLowerCase().includes(q)
        );
      }
    }

    return result;
  }

  /**
   * Returns total count of audit records matching filter criteria.
   */
  public async getAuditTrailCount(filter?: AuditTrailFilter): Promise<number> {
    await this.ensureLoaded();
    const source = await this.getFullRecords();
    const filtered = this.applyFilters(filter, source);
    return filtered.length;
  }

  /**
   * Retrieves audit records matching filter criteria with pagination and sorting.
   */
  public async getAuditTrail(filter?: AuditTrailFilter): Promise<AuditRecord[]> {
    await this.ensureLoaded();
    const source = await this.getFullRecords();
    const result = this.applyFilters(filter, source);

    if (filter?.sortDirection === 'desc') {
      result.sort((a, b) => {
        const epochA = a.epoch ?? LEGACY_AUDIT_EPOCH;
        const epochB = b.epoch ?? LEGACY_AUDIT_EPOCH;
        if (epochA !== epochB) return epochB - epochA;
        return b.sequence - a.sequence;
      });
    } else {
      result.sort((a, b) => {
        const epochA = a.epoch ?? LEGACY_AUDIT_EPOCH;
        const epochB = b.epoch ?? LEGACY_AUDIT_EPOCH;
        if (epochA !== epochB) return epochA - epochB;
        return a.sequence - b.sequence;
      });
    }

    const offset = filter?.offset;
    const limit = filter?.limit;
    const sliced = result.slice(offset ?? 0, (offset ?? 0) + (limit ?? result.length));

    // Return detached copies to preserve immutability
    return sliced.map((r) => ({ ...r }));
  }

  /**
   * Internal validator for a specific epoch chain.
   * Validates:
   * 1. Monotonic sequence contiguity (1..N) starting at sequence 1
   * 2. First record anchored to GENESIS_PREVIOUS_HASH
   * 3. Unbroken previousHash cryptographic chain linkage
   * 4. SHA-256 canonical preimage recomputation
   */
  private async verifyEpochChain(targetEpoch: number): Promise<AuditVerificationResult> {
    await this.ensureLoaded();
    const source = await this.getFullRecords();
    const epochRecords = source
      .filter((r) => (r.epoch ?? LEGACY_AUDIT_EPOCH) === targetEpoch)
      .sort((a, b) => a.sequence - b.sequence);

    const total = epochRecords.length;
    if (total === 0) {
      return { valid: true, totalRecords: 0 };
    }

    let expectedPrevHash = GENESIS_PREVIOUS_HASH;

    for (let i = 0; i < epochRecords.length; i++) {
      const rec = epochRecords[i];
      const expectedSequence = i + 1;

      // 1. Sequence contiguity
      if (rec.sequence !== expectedSequence) {
        return {
          valid: false,
          totalRecords: total,
          corruptedRecordId: rec.id,
          brokenSequence: rec.sequence,
          reason: `Sequence break at position ${i + 1}: expected sequence ${expectedSequence}, but found ${rec.sequence}. Records may have been deleted, inserted, or reordered.`,
        };
      }

      // 2. Cryptographic previousHash link
      if (rec.previousHash !== expectedPrevHash) {
        return {
          valid: false,
          totalRecords: total,
          corruptedRecordId: rec.id,
          brokenSequence: rec.sequence,
          expectedHash: expectedPrevHash,
          actualHash: rec.previousHash,
          reason: `Broken cryptographic hash chain at record #${rec.sequence} (${rec.id}). Previous hash does not match predecessor record hash.`,
        };
      }

      // 3. Payload hash recomputation
      const recomputedHash = await computeRecordHash(rec);
      if (rec.recordHash !== recomputedHash) {
        return {
          valid: false,
          totalRecords: total,
          corruptedRecordId: rec.id,
          brokenSequence: rec.sequence,
          expectedHash: recomputedHash,
          actualHash: rec.recordHash,
          reason: `Corrupted payload at record #${rec.sequence} (${rec.id}). Stored hash does not match recomputed SHA-256 payload digest. Record data has been altered.`,
        };
      }

      expectedPrevHash = rec.recordHash;
    }

    return { valid: true, totalRecords: total };
  }

  /**
   * Cryptographically verifies the current audit epoch (CURRENT_AUDIT_EPOCH = 2).
   * Validates fresh genesis, sequence 1..N, hash chaining, and payload hashes.
   */
  public async verifyCurrentEpoch(): Promise<AuditVerificationResult> {
    return this.verifyEpochChain(CURRENT_AUDIT_EPOCH);
  }

  /**
   * Diagnostic verification for the legacy archive chain (LEGACY_AUDIT_EPOCH = 1).
   * Evaluates historical records without modifying or repairing them.
   */
  public async verifyLegacyChain(): Promise<AuditVerificationResult> {
    return this.verifyEpochChain(LEGACY_AUDIT_EPOCH);
  }

  /**
   * Validates hash chain integrity.
   * If epoch is specified, verifies that specific epoch.
   * Otherwise, if only current epoch records exist, verifies current epoch;
   * if legacy records exist, reports legacy diagnostics.
   */
  public async verifyChainIntegrity(epoch?: number): Promise<AuditVerificationResult> {
    await this.ensureLoaded();
    if (epoch !== undefined) {
      return this.verifyEpochChain(epoch);
    }
    const allRecords = await this.getFullRecords();
    const hasCurrent = allRecords.some((r) => r.epoch === CURRENT_AUDIT_EPOCH);
    const hasLegacy = allRecords.some(
      (r) => (r.epoch ?? LEGACY_AUDIT_EPOCH) === LEGACY_AUDIT_EPOCH
    );
    if (hasCurrent && !hasLegacy) {
      return this.verifyEpochChain(CURRENT_AUDIT_EPOCH);
    }
    return this.verifyEpochChain(LEGACY_AUDIT_EPOCH);
  }

  public async getAuditRecordById(id: string): Promise<AuditRecord | null> {
    await this.ensureLoaded();
    const inMemory = this.records.find((r) => r.id === id);
    if (inMemory) return { ...inMemory };
    const allRecords = await this.getFullRecords();
    const found = allRecords.find((r) => r.id === id);
    return found ? { ...found } : null;
  }

  public async getAuditTrailForDocument(documentId: string): Promise<AuditRecord[]> {
    return this.getAuditTrail({ documentId });
  }

  /**
   * Retrieves diagnostics regarding in-memory window retention, truncation, and anchor.
   */
  public getRetentionInfo(): {
    retainedCount: number;
    truncatedCount: number;
    totalCount: number;
    anchorSequence: number | null;
    anchorHash: string | null;
    maxInMemoryRecords: number;
  } {
    return {
      retainedCount: this.records.length,
      truncatedCount: this.truncatedCount,
      totalCount: this.records.length + this.truncatedCount,
      anchorSequence: this.chainAnchor ? this.chainAnchor.sequence : null,
      anchorHash: this.chainAnchor ? this.chainAnchor.recordHash : null,
      maxInMemoryRecords: getAuditRetentionPolicy().maxInMemoryRecords,
    };
  }

  /**
   * Generates a self-contained, export-only archive of legacy epoch audit records.
   * MCA Rule 3(1) Compliance: strictly read-only; never purges, deletes, or compacts records.
   */
  public async archiveLegacyEpoch(): Promise<{
    json: string;
    recordCount: number;
    manifest: {
      exportedAt: string;
      recordCount: number;
      firstSequence: number | null;
      lastSequence: number | null;
      lastRecordHash: string | null;
    };
  }> {
    await this.ensureLoaded();
    const allRecords = await this.getFullRecords();
    const legacyRecords = allRecords
      .filter((r) => (r.epoch ?? LEGACY_AUDIT_EPOCH) === LEGACY_AUDIT_EPOCH)
      .sort((a, b) => a.sequence - b.sequence);

    const recordCount = legacyRecords.length;
    if (recordCount === 0) {
      const emptyManifest = {
        exportedAt: new Date().toISOString(),
        recordCount: 0,
        firstSequence: null,
        lastSequence: null,
        lastRecordHash: null,
      };
      return {
        json: JSON.stringify({ manifest: emptyManifest, records: [] }, null, 2),
        recordCount: 0,
        manifest: emptyManifest,
      };
    }

    const firstSequence = legacyRecords[0].sequence;
    const lastSequence = legacyRecords[recordCount - 1].sequence;
    const lastRecordHash = legacyRecords[recordCount - 1].recordHash;

    const manifest = {
      exportedAt: new Date().toISOString(),
      recordCount,
      firstSequence,
      lastSequence,
      lastRecordHash,
    };

    return {
      json: JSON.stringify({ manifest, records: legacyRecords }, null, 2),
      recordCount,
      manifest,
    };
  }

  /**
   * Waits for all pending asynchronous append operations to settle.
   */
  public async waitForIdle(): Promise<void> {
    await this.appendQueue;
  }

  /**
   * Exports full audit trail formatted as RFC 4180 CSV, including epoch and legacy status.
   */
  public async exportAuditTrailAsCsv(filter?: AuditTrailFilter): Promise<string> {
    const records = await this.getAuditTrail(filter);
    const headers = [
      'Epoch',
      'Status',
      'Sequence',
      'Timestamp',
      'User ID',
      'User Name',
      'User Role',
      'Action Type',
      'Document Type',
      'Document ID',
      'Summary',
      'Previous Hash',
      'Record Hash',
    ];

    const escapeCell = (val: any) => {
      if (val === null || val === undefined) return '';
      const str = String(val);
      if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const rows = records.map((r) => {
      const epoch = r.epoch ?? LEGACY_AUDIT_EPOCH;
      const epochStatus = epoch === CURRENT_AUDIT_EPOCH ? 'Current' : 'Legacy';
      return [
        epoch,
        epochStatus,
        r.sequence,
        r.timestamp,
        escapeCell(r.userId),
        escapeCell(r.userName),
        escapeCell(r.userRole),
        escapeCell(r.actionType),
        escapeCell(r.documentType),
        escapeCell(r.documentId),
        escapeCell(r.summary),
        r.previousHash,
        r.recordHash,
      ];
    });

    return [headers.join(','), ...rows.map((row) => row.join(','))].join('\r\n');
  }

  /**
   * Exports full audit trail formatted as JSON, including epoch and legacy status.
   */
  public async exportAuditTrailAsJson(filter?: AuditTrailFilter): Promise<string> {
    const records = await this.getAuditTrail(filter);
    const exportData = records.map((r) => {
      const epoch = r.epoch ?? LEGACY_AUDIT_EPOCH;
      return {
        ...r,
        epoch,
        epochStatus: epoch === CURRENT_AUDIT_EPOCH ? 'Current' : 'Legacy',
      };
    });
    return JSON.stringify(exportData, null, 2);
  }

  // --- Strict Statutory Immutability Protections ---
  public updateRecord(_id: string, _data: any): never {
    throw new Error('Audit record mutation rejected: Audit records are immutable under MCA Rule 3(1).');
  }

  public deleteRecord(_id: string): never {
    throw new Error('Audit record deletion rejected: Audit trail cannot be purged or deleted.');
  }

  public purge(): never {
    throw new Error('Audit record deletion rejected: Audit trail cannot be purged or deleted.');
  }

  public clear(): never {
    throw new Error('Audit record deletion rejected: Audit trail cannot be purged or deleted.');
  }

  // --- Test & Diagnostic Utilities ---
  public async reloadFromStorage(): Promise<void> {
    this.loaded = false;
    this.records = [];
    this.truncatedCount = 0;
    this.chainAnchor = null;
    await this.ensureLoaded();
  }

  public async _resetForTesting(): Promise<void> {
    await this.waitForIdle();
    this.records = [];
    this.loaded = true;
    this.truncatedCount = 0;
    this.chainAnchor = null;
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY_AUDIT_LOGS);
    }
  }

  public _setRecordsForTesting(records: AuditRecord[]): void {
    this.records = records.map((r) => ({ ...r }));
    this.loaded = true;
    this.truncatedCount = 0;
    this.chainAnchor = null;
  }
}

export const auditTrail = new AuditTrailService();
