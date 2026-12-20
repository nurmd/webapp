import PouchDB from 'pouchdb-browser';
import { CompanyProfile } from '../models/company.ts';
import { Party } from '../models/party.ts';
import { InventoryItem, StockAdjustment } from '../models/item.ts';
import { Invoice } from '../models/invoice.ts';
import { PurchaseBill } from '../models/purchase.ts';
import { Expense } from '../models/expense.ts';
import { Voucher } from '../core/accounting/voucherTypes.ts';
import {
  QueuedWrite,
  QueuedWriteOp,
  WriteQueueHealth,
  readQueue,
  enqueueWrite,
  removeWrite,
  recordFailure,
  getDueWrites,
  getWriteQueueHealth,
  makeAllWritesDue,
} from './db/writeQueue.ts';
import {
  SAFE_THREE_WAY_MERGE_ENABLED,
  assertManualConflictResolution,
  type ConflictResolutionChoice,
} from './conflictPolicy.ts';
import { threeWayMerge } from '../core/sync/threeWayMerge.ts';
import {
  classifyConflict,
  computeTriageCounts,
  type ConflictTriageClass,
  type ConflictTriageCounts,
} from '../core/sync/conflictTriage.ts';
import {
  isDocDivergent,
  hasOnlyDerivedDivergence,
  getDerivedDivergenceFields,
} from '../core/sync/derivedFields.ts';
import { redactSyncUrl } from '../core/utils/syncUrl.ts';

export type { QueuedWrite, QueuedWriteOp, WriteQueueHealth };

export type SyncStatus = 'offline' | 'connecting' | 'synced' | 'syncing' | 'error';

export const DEFAULT_COUCHDB_REMOTE_URL = '';

export {
  DEFAULT_LOCAL_DB_NAME,
  DEMO_LOCAL_DB_NAME,
  POUCH_PERSIST_KEYS,
  LOCAL_DATABASES_REGISTRY_KEY,
} from './db/localDbConstants.ts';
import {
  DEFAULT_LOCAL_DB_NAME,
  DEMO_LOCAL_DB_NAME,
  POUCH_PERSIST_KEYS,
  LOCAL_DATABASES_REGISTRY_KEY,
} from './db/localDbConstants.ts';

/**
 * Rejects if `promise` does not settle within `ms`. The underlying operation is
 * abandoned (it may still be pending in the browser), which is acceptable for
 * recovery probes and bounded queue drains.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Bounded timeouts used by {@link PouchService.repairLocalDatabase}. Exposed so
 * tests can shrink them; production uses the defaults.
 */
export interface RepairTimeouts {
  probeMs: number;
  closeMs: number;
  destroyMs: number;
  restoreMs: number;
}

export const DEFAULT_REPAIR_TIMEOUTS: RepairTimeouts = {
  probeMs: 3000,
  closeMs: 3000,
  destroyMs: 8000,
  restoreMs: 120000,
};

/**
 * Computes deterministic 32-bit FNV-1a hex hash of a string.
 */
export function computeUrlHash(url: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) {
    hash ^= url.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Derives a deterministic local PouchDB name for a remote CouchDB URL.
 * Format: `vyapar_remote_<sanitized-db-name>_<short-hash>`
 * Normalizes by stripping inline credentials and trailing slashes.
 */
export function getPerRemoteDbName(remoteUrl: string): string {
  const clean = (remoteUrl || '').trim();
  if (!clean) return DEFAULT_LOCAL_DB_NAME;

  let sanitizedUrl = clean;
  let pathname = '';

  const credsMatch = clean.match(/^(https?:\/\/)([^/@:]+):(.*)@([^/@:]+)(:\d+)?(\/.*)?$/i);
  if (credsMatch) {
    const [, protocol, , , host, port = '', rest = ''] = credsMatch;
    const cleanRest = (rest || '').replace(/\/+$/, '') || '';
    pathname = cleanRest;
    sanitizedUrl = `${protocol}${host}${port}${cleanRest}`;
  } else {
    try {
      const parsed = new URL(clean);
      pathname = parsed.pathname.replace(/\/+$/, '') || '';
      sanitizedUrl = `${parsed.origin}${pathname}`;
    } catch {
      // If unparseable by new URL(), strip credentials using regex fallback
      const stripped = clean.replace(/^(https?:\/\/)([^/@:]+):(.*)@/i, '$1');
      sanitizedUrl = stripped.replace(/\/+$/, '');
      const protoIndex = sanitizedUrl.indexOf('://');
      const pathIndex = protoIndex >= 0 ? sanitizedUrl.indexOf('/', protoIndex + 3) : -1;
      if (pathIndex >= 0) {
        pathname = sanitizedUrl.substring(pathIndex);
      }
    }
  }

  const segments = pathname.split('/').filter(Boolean);
  const dbSegment = segments[segments.length - 1] || 'db';
  const sanitizedDb = dbSegment.toLowerCase().replace(/[^a-z0-9_]/g, '_').substring(0, 24);
  const hash = computeUrlHash(sanitizedUrl.toLowerCase());
  return `vyapar_remote_${sanitizedDb}_${hash}`;
}

// The sync URL is user configuration. It is persisted redundantly so that a
// browser-storage reset or an app update cannot silently disconnect the device.
const SYNC_URL_STORAGE_KEY = 'couchdb_remote_url';
const SYNC_URL_LOCAL_DOC_ID = '_local/sync_remote_url';
const SYNC_URL_ANDROID_PREF_KEY = 'couchdb_remote_url';

function readAndroidPreferenceSync(key: string): string {
  try {
    if (typeof window !== 'undefined') {
      const bridge = (window as any).AndroidBridge;
      if (bridge && typeof bridge.getPreference === 'function') {
        const val = bridge.getPreference(key);
        return typeof val === 'string' ? val.trim() : '';
      }
    }
  } catch {}
  return '';
}

/**
 * Determines the currently active local PouchDB database name.
 * Priority:
 * 1. Demo Mode -> 'vyapar_demo'
 * 2. Explicitly set active DB in localStorage -> `gst_active_local_db`
 * 3. Saved remote URL (localStorage or synchronous Android SharedPreferences fallback) -> per-remote DB `vyapar_remote_<name>_<hash>`
 * 4. Default -> 'vyapar_fintech_store'
 * Persists the derived active DB at startup so subsequent reads remain consistent across reloads.
 */
export function determineActiveLocalDbName(): string {
  let activeDb: string = DEFAULT_LOCAL_DB_NAME;

  try {
    if (typeof localStorage !== 'undefined') {
      const isDemoMode = localStorage.getItem(POUCH_PERSIST_KEYS.DEMO_MODE) === 'true';
      if (isDemoMode) {
        return DEMO_LOCAL_DB_NAME;
      }
      const explicit = localStorage.getItem(POUCH_PERSIST_KEYS.ACTIVE_LOCAL_DB);
      if (explicit && explicit.trim()) {
        return explicit.trim();
      }
      let savedRemote =
        localStorage.getItem(SYNC_URL_STORAGE_KEY) ||
        localStorage.getItem(POUCH_PERSIST_KEYS.SYNC_REMOTE_URL) ||
        '';

      // Read Android SharedPreferences synchronously if localStorage was wiped or empty
      if (!savedRemote.trim()) {
        const fromAndroid = readAndroidPreferenceSync(SYNC_URL_ANDROID_PREF_KEY);
        if (fromAndroid.trim()) {
          savedRemote = fromAndroid.trim();
          try {
            localStorage.setItem(SYNC_URL_STORAGE_KEY, savedRemote);
            localStorage.setItem(POUCH_PERSIST_KEYS.SYNC_REMOTE_URL, savedRemote);
          } catch {}
        }
      }

      if (savedRemote && savedRemote.trim()) {
        activeDb = getPerRemoteDbName(savedRemote);
      }
    }
  } catch {}

  // Persist the derived active DB at startup
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(POUCH_PERSIST_KEYS.ACTIVE_LOCAL_DB, activeDb);
    }
  } catch {}

  return activeDb;
}

export interface SyncConflict {
  id: string; // e.g. `${docId}#${conflictingRev}`
  docId: string; // e.g. 'invoice:INV-001'
  docType: string;
  entityId: string;
  winningRev: string;
  conflictingRev: string;
  winningDoc: any;
  conflictingDoc: any;
  conflictingFields?: string[];
  triageClass?: ConflictTriageClass;
  detectedAt: string;
}

export interface ReplicatedTombstone {
  _id: string; // `tombstone:${type}:${id}`
  _rev?: string;
  docType: 'tombstone';
  targetType: string;
  targetId: string;
  deletedAt: string;
  syncedAt: string;
}

export interface PouchSyncState {
  status: SyncStatus;
  remoteUrl: string;
  lastSyncedAt?: string;
  error?: string;
  pendingChanges: number;
  conflicts?: SyncConflict[];
  conflictsCount?: number;
  triageCounts?: ConflictTriageCounts;
  autoResolvedConflicts?: number;
  autoMergedConflicts?: number;
  writeQueue?: WriteQueueHealth;
}

export interface PouchDocChange {
  id: string;
  doc?: any;
  deleted?: boolean;
}

export type SyncListener = (state: PouchSyncState) => void;
export type DataChangeListener = (change?: PouchDocChange) => void;

export interface LocalDatabaseEntry {
  localDbName: string;
  remoteUrl?: string;
  label: string;
  type: 'offline' | 'demo' | 'remote';
  lastUsedAt: string;
}

export const CONFLICT_SWEEP_DEBOUNCE_MS = 1500;

let activePouchInstance: PouchService | null = null;

export class PouchService {
  private localDB: PouchDB.Database;
  private syncHandler: PouchDB.Replication.Sync<object> | null = null;
  private listeners: Set<SyncListener> = new Set();
  private changeListeners: Set<DataChangeListener> = new Set();
  private explicitConflicts: Map<string, SyncConflict> = new Map();
  private autoResolvedConflictCount = 0;
  private autoMergedConflictCount = 0;
  private conflictSweepPromise: Promise<{ purged: number; merged: number; conflicts: SyncConflict[] }> | null = null;
  private conflictSweepTimer: ReturnType<typeof setTimeout> | null = null;

  private currentState: PouchSyncState = {
    status: 'offline',
    remoteUrl: '',
    pendingChanges: 0,
    conflicts: [],
    conflictsCount: 0,
    writeQueue: { pending: 0, retrying: 0, failed: 0, dropped: 0, errors: [] },
  };
  private pushError: string | null = null;
  private pullError: string | null = null;
  private syncStartPromise: Promise<void> | null = null;
  private activeDbName: string = DEFAULT_LOCAL_DB_NAME;
  private isDrainingWriteQueue: boolean = false;
  private writeQueueTimer: any = null;
  /** Per-entry cap for a single queue replay. A wedged store trips this. */
  private writeQueueEntryTimeoutMs = 5000;
  /** Set when the drain breaker trips; schedules a long backoff instead of churn. */
  private writeQueueBreakerTripped = false;
  /** Physical IndexedDB replica epoch; see POUCH_PERSIST_KEYS.DB_EPOCH. */
  private localDbEpoch = 0;

  private static epochKey(dbName: string): string {
    return `${POUCH_PERSIST_KEYS.DB_EPOCH}_${dbName}`;
  }

  private static loadLocalDbEpoch(dbName: string): number {
    try {
      const raw = localStorage.getItem(PouchService.epochKey(dbName));
      const parsed = raw ? Number.parseInt(raw, 10) : 0;
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch {
      return 0;
    }
  }

  private static persistLocalDbEpoch(dbName: string, epoch: number): void {
    try {
      localStorage.setItem(PouchService.epochKey(dbName), String(epoch));
    } catch {
      // best effort
    }
  }

  /** Physical PouchDB/IndexedDB name for a logical database name. */
  private static physicalDbName(dbName: string, epoch: number): string {
    return epoch > 0 ? `${dbName}__r${epoch}` : dbName;
  }

  public getWriteQueueHealth(): WriteQueueHealth {
    return getWriteQueueHealth(this.activeDbName);
  }

  public getActiveDbName(): string {
    return this.activeDbName;
  }

  public isDemoMode(): boolean {
    return this.activeDbName === DEMO_LOCAL_DB_NAME;
  }

  public isRemoteDbActive(): boolean {
    return this.activeDbName.startsWith('vyapar_remote_');
  }

  public shouldSync(): boolean {
    if (this.isDemoMode()) return false;
    const saved = this.getStoredRemoteUrl();
    if (!saved || !saved.trim()) return false;
    return getPerRemoteDbName(saved.trim()) === this.activeDbName;
  }

  public static activateLocalDatabase(opts: {
    localDbName: string;
    remoteUrl?: string;
    mode?: 'normal' | 'demo';
    label?: string;
  }): void {
    if (typeof localStorage === 'undefined') return;

    const localDbName = opts.localDbName.trim();
    const isDemo = opts.mode === 'demo' || localDbName === DEMO_LOCAL_DB_NAME;
    const isRemote = localDbName.startsWith('vyapar_remote_');
    const type: 'offline' | 'demo' | 'remote' = isDemo ? 'demo' : isRemote ? 'remote' : 'offline';

    const cleanRemoteUrl = (opts.remoteUrl || '').trim();

    localStorage.setItem(POUCH_PERSIST_KEYS.ACTIVE_LOCAL_DB, localDbName);
    localStorage.setItem(POUCH_PERSIST_KEYS.DEMO_MODE, isDemo ? 'true' : 'false');

    // Synchronous active-instance switch maintained because tests and immediate reloads rely on it.
    // Callers in production must perform a window.location.reload() before CRUD operations so
    // that domain caches and PouchDB singletons rehydrate cleanly from the new database.
    if (activePouchInstance) {
      if (activePouchInstance.writeQueueTimer) {
        clearTimeout(activePouchInstance.writeQueueTimer);
        activePouchInstance.writeQueueTimer = null;
      }
      if (activePouchInstance.syncHandler) {
        activePouchInstance.syncHandler.cancel();
        activePouchInstance.syncHandler = null;
      }
      activePouchInstance.activeDbName = localDbName;
      try {
        activePouchInstance.localDbEpoch = PouchService.loadLocalDbEpoch(localDbName);
        activePouchInstance.localDB = activePouchInstance.createLocalDb(localDbName);
        activePouchInstance.setupChangesListener();
      } catch {}
      activePouchInstance.scheduleWriteQueueDrain();
      activePouchInstance.notifySyncState();
    }

    if (cleanRemoteUrl) {
      localStorage.setItem(SYNC_URL_STORAGE_KEY, cleanRemoteUrl);
      localStorage.setItem(POUCH_PERSIST_KEYS.SYNC_REMOTE_URL, cleanRemoteUrl);
      try {
        if (typeof window !== 'undefined') {
          const bridge = (window as any).AndroidBridge;
          if (bridge && typeof bridge.setPreference === 'function') {
            bridge.setPreference('couchdb_remote_url', cleanRemoteUrl);
          }
        }
      } catch {}
    }

    try {
      const existingRaw = localStorage.getItem(LOCAL_DATABASES_REGISTRY_KEY);
      let registry: LocalDatabaseEntry[] = existingRaw ? JSON.parse(existingRaw) : [];
      if (!Array.isArray(registry)) registry = [];

      const label =
        opts.label ||
        (isDemo ? 'Demo Sandbox' : isRemote ? `Cloud Database (${localDbName})` : 'Offline Primary Database');

      const existingIdx = registry.findIndex((e) => e.localDbName === localDbName);
      const entry: LocalDatabaseEntry = {
        localDbName,
        remoteUrl: cleanRemoteUrl || (existingIdx >= 0 ? registry[existingIdx].remoteUrl : undefined),
        label,
        type,
        lastUsedAt: new Date().toISOString(),
      };

      if (existingIdx >= 0) {
        registry[existingIdx] = entry;
      } else {
        registry.push(entry);
      }

      localStorage.setItem(LOCAL_DATABASES_REGISTRY_KEY, JSON.stringify(registry));
    } catch (e) {
      console.warn('Failed to update local databases registry:', e);
    }
  }

  public static getRegisteredDatabases(): LocalDatabaseEntry[] {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(LOCAL_DATABASES_REGISTRY_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) return parsed;
        }
      }
    } catch {}
    return [
      {
        localDbName: DEFAULT_LOCAL_DB_NAME,
        label: 'Offline Primary Database',
        type: 'offline',
        lastUsedAt: new Date().toISOString(),
      },
    ];
  }

  public static switchToRemoteDb(remoteUrl: string): string {
    const cleanUrl = (remoteUrl || '').trim();
    const perRemoteDb = getPerRemoteDbName(cleanUrl);

    // Strip protocol first, then any inline credentials so URLs without credentials are not blanked
    let displayHostAndDb = cleanUrl.replace(/^https?:\/\//i, '');
    displayHostAndDb = displayHostAndDb.replace(/^[^/@]+@/, '');
    displayHostAndDb = displayHostAndDb.replace(/\/+$/, '');
    const label = `Cloud Sync (${displayHostAndDb || cleanUrl})`;

    PouchService.activateLocalDatabase({
      localDbName: perRemoteDb,
      remoteUrl: cleanUrl,
      mode: 'normal',
      label,
    });
    return perRemoteDb;
  }

  public static switchToOfflineDb(): void {
    PouchService.activateLocalDatabase({
      localDbName: DEFAULT_LOCAL_DB_NAME,
      mode: 'normal',
      label: 'Offline Primary Database',
    });
  }

  public static reconnectCloudDb(): boolean {
    if (typeof localStorage === 'undefined') return false;
    const savedRemote =
      localStorage.getItem(SYNC_URL_STORAGE_KEY) ||
      localStorage.getItem(POUCH_PERSIST_KEYS.SYNC_REMOTE_URL) ||
      '';
    if (!savedRemote.trim()) return false;
    PouchService.switchToRemoteDb(savedRemote);
    return true;
  }

  public static enterDemoMode(): void {
    if (typeof localStorage !== 'undefined') {
      const currentActive = localStorage.getItem(POUCH_PERSIST_KEYS.ACTIVE_LOCAL_DB) || DEFAULT_LOCAL_DB_NAME;
      const currentRemote =
        localStorage.getItem(SYNC_URL_STORAGE_KEY) ||
        localStorage.getItem(POUCH_PERSIST_KEYS.SYNC_REMOTE_URL) ||
        '';
      localStorage.setItem(POUCH_PERSIST_KEYS.PRE_DEMO_DB, currentActive);
      localStorage.setItem(POUCH_PERSIST_KEYS.PRE_DEMO_REMOTE, currentRemote);
      localStorage.setItem(POUCH_PERSIST_KEYS.PENDING_DEMO_LOAD, 'true');

      PouchService.activateLocalDatabase({
        localDbName: DEMO_LOCAL_DB_NAME,
        mode: 'demo',
        label: 'Demo Sandbox',
      });
    }
  }

  public static exitDemoMode(): void {
    if (typeof localStorage !== 'undefined') {
      const preDb = localStorage.getItem(POUCH_PERSIST_KEYS.PRE_DEMO_DB) || DEFAULT_LOCAL_DB_NAME;
      const preRemote = localStorage.getItem(POUCH_PERSIST_KEYS.PRE_DEMO_REMOTE) || '';

      PouchService.activateLocalDatabase({
        localDbName: preDb,
        remoteUrl: preRemote,
        mode: 'normal',
      });

      localStorage.removeItem(POUCH_PERSIST_KEYS.PRE_DEMO_DB);
      localStorage.removeItem(POUCH_PERSIST_KEYS.PRE_DEMO_REMOTE);
      localStorage.removeItem(POUCH_PERSIST_KEYS.PENDING_DEMO_LOAD);
    }
  }

  constructor() {
    activePouchInstance = this;
    this.activeDbName = determineActiveLocalDbName();
    this.currentState = {
      status: 'offline',
      remoteUrl: this.getStoredRemoteUrl() || '',
      pendingChanges: 0,
      conflicts: [],
      conflictsCount: 0,
      lastSyncedAt: this.getPersistedLastSyncedAt(),
      writeQueue: getWriteQueueHealth(this.activeDbName),
    };
    try {
      this.localDbEpoch = PouchService.loadLocalDbEpoch(this.activeDbName);
      this.localDB = this.createLocalDb();
      this.setupChangesListener();
    } catch {
      this.localDB = {
        changes: () => ({ on: () => ({ on: () => {} }) }),
        get: async () => { throw { status: 404 }; },
        put: async () => ({ ok: true }),
        remove: async () => ({ ok: true }),
        allDocs: async () => ({ rows: [] }),
        bulkDocs: async () => [],
      } as any;
    }

    // Auto-reconnect when device comes online or screen/app becomes visible.
    // Sync runs strictly when shouldSync() is true (activeDb is vyapar_remote_* and URL is saved).
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        void this.drainWriteQueue();
        if (!this.shouldSync()) return;
        const saved = this.getStoredRemoteUrl();
        if (saved) {
          void this.startSync(saved);
        }
      });
      window.addEventListener('offline', () => {
        this.notifySyncState({ status: 'offline' });
      });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          void this.drainWriteQueue();
        }
        if (!this.shouldSync()) return;
        if (document.visibilityState === 'visible') {
          const saved = this.getStoredRemoteUrl();
          if (saved && (!this.syncHandler || this.currentState.status === 'error' || this.currentState.status === 'offline')) {
            void this.startSync(saved);
          }
        }
      });
    }

    // Auto-sync gate on startup (50ms deferred).
    // Sync only starts when shouldSync() is true (activeDb is vyapar_remote_* and URL is saved).
    setTimeout(() => {
      void this.drainWriteQueue();
      if (!this.shouldSync()) {
        console.info(`[PouchDB] Auto-sync disarmed for database '${this.activeDbName}'.`);
        return;
      }
      const savedRemote = this.getStoredRemoteUrl();
      if (savedRemote) {
        void this.startSync(savedRemote);
      }
    }, 50);
  }

  private getAndroidBridge(): any {
    if (typeof window === 'undefined') return null;
    return (window as any).AndroidBridge || null;
  }

  private readAndroidPreference(key: string): string {
    try {
      const bridge = this.getAndroidBridge();
      if (bridge && typeof bridge.getPreference === 'function') {
        const value = bridge.getPreference(key);
        return typeof value === 'string' ? value.trim() : '';
      }
    } catch {
      // Android bridge is optional (PWA / browser).
    }
    return '';
  }

  private writeAndroidPreference(key: string, value: string): void {
    try {
      const bridge = this.getAndroidBridge();
      if (bridge && typeof bridge.setPreference === 'function') {
        bridge.setPreference(key, value);
      }
    } catch {
      // Best-effort only.
    }
  }

  private removeAndroidPreference(key: string): void {
    try {
      const bridge = this.getAndroidBridge();
      if (bridge && typeof bridge.removePreference === 'function') {
        bridge.removePreference(key);
      }
    } catch {
      // Best-effort only.
    }
  }

  private getLastSyncedAtKey(dbName: string = this.activeDbName): string {
    return `${POUCH_PERSIST_KEYS.LAST_SYNCED_AT}_${dbName}`;
  }

  public getPersistedLastSyncedAt(dbName: string = this.activeDbName): string | undefined {
    try {
      if (typeof localStorage !== 'undefined') {
        const perDb = localStorage.getItem(this.getLastSyncedAtKey(dbName));
        if (perDb && perDb.trim()) return perDb.trim();
      }
    } catch {}
    const pref = this.readAndroidPreference(this.getLastSyncedAtKey(dbName));
    return pref || undefined;
  }

  private persistLastSyncedAt(timestamp: string): void {
    if (!timestamp || !timestamp.trim()) return;
    const clean = timestamp.trim();
    const dbKey = this.getLastSyncedAtKey();
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(dbKey, clean);
      }
    } catch {}
    this.writeAndroidPreference(dbKey, clean);
  }

  /**
   * Returns the configured remote URL without side effects. Checks
   * localStorage 'couchdb_remote_url', then 'gst_sync_remote_url', then Android SharedPreferences.
   */
  public getStoredRemoteUrl(): string {
    try {
      if (typeof localStorage !== 'undefined') {
        const saved = localStorage.getItem(SYNC_URL_STORAGE_KEY);
        if (saved && saved.trim()) return saved.trim();
        const alt = localStorage.getItem(POUCH_PERSIST_KEYS.SYNC_REMOTE_URL);
        if (alt && alt.trim()) return alt.trim();
      }
    } catch {
      // Storage may be unavailable in private browsing.
    }
    return this.readAndroidPreference(SYNC_URL_ANDROID_PREF_KEY);
  }

  private async persistRemoteUrl(remoteUrl: string): Promise<void> {
    const clean = remoteUrl.trim();
    if (!clean) {
      await this.removePersistedRemoteUrl();
      return;
    }

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SYNC_URL_STORAGE_KEY, clean);
        localStorage.setItem(POUCH_PERSIST_KEYS.SYNC_REMOTE_URL, clean);
      }
    } catch {
      // Ignore localStorage failures; Android prefs remain available.
    }
    this.writeAndroidPreference(SYNC_URL_ANDROID_PREF_KEY, clean);

    try {
      let rev: string | undefined;
      try {
        const existing = (await this.localDB.get(SYNC_URL_LOCAL_DOC_ID)) as any;
        rev = existing?._rev;
      } catch (e: any) {
        if (e?.status !== 404) throw e;
      }
      await this.localDB.put({
        _id: SYNC_URL_LOCAL_DOC_ID,
        _rev: rev,
        remoteUrl: clean,
        updatedAt: new Date().toISOString(),
      });
    } catch {
      // Local doc storage is a backup layer; never fail the sync lifecycle.
    }
  }

  private async removePersistedRemoteUrl(): Promise<void> {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(SYNC_URL_STORAGE_KEY);
        localStorage.removeItem(POUCH_PERSIST_KEYS.SYNC_REMOTE_URL);
      }
    } catch {
      // Ignore.
    }
    this.removeAndroidPreference(SYNC_URL_ANDROID_PREF_KEY);

    try {
      const existing = await this.localDB.get(SYNC_URL_LOCAL_DOC_ID);
      await this.localDB.remove(existing);
    } catch {
      // Already absent.
    }
  }

  // --- Remote CouchDB Continuous Two-Way Sync ---

  public getSyncState(): PouchSyncState {
    return { ...this.currentState };
  }

  public subscribeSync(listener: SyncListener): () => void {
    this.listeners.add(listener);
    listener(this.currentState);
    return () => this.listeners.delete(listener);
  }

  public subscribeDataChange(listener: DataChangeListener): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  private notifySyncState(partial: Partial<PouchSyncState> = {}) {
    if (partial.lastSyncedAt) {
      this.persistLastSyncedAt(partial.lastSyncedAt);
    }
    const writeQueue = partial.writeQueue ?? getWriteQueueHealth(this.activeDbName);
    // The durable queue is the truthful floor for "work not yet pushed". Previously
    // this stayed at 0 while hundreds of writes were stuck, so diagnostics claimed
    // everything was fine. Explicit values (e.g. 0 after a clean sync) still win.
    const derivedPending = writeQueue.pending;
    const pendingChanges =
      partial.pendingChanges ?? Math.max(this.currentState.pendingChanges || 0, derivedPending);
    this.currentState = { ...this.currentState, ...partial, pendingChanges, writeQueue };
    this.listeners.forEach((l) => l(this.currentState));
  }

  private notifyDataChange(change?: PouchDocChange) {
    this.changeListeners.forEach((l) => l(change));
  }

  private createRemoteDB(remoteUrl: string): PouchDB.Database {
    const cleanUrl = remoteUrl.trim();
    let sanitizedUrl = cleanUrl;
    let authConfig: { username?: string; password?: string } | undefined;

    // Check for credentials in URL (including unencoded special characters like #, :, or @ in passwords)
    const credsMatch = cleanUrl.match(/^(https?:\/\/)([^/@:]+):(.*)@([^/@:]+)(:\d+)?(\/.*)?$/i);
    if (credsMatch) {
      const [, protocol, username, password, host, port = '', rest = ''] = credsMatch;
      authConfig = {
        username: decodeURIComponent(username),
        password: decodeURIComponent(password),
      };
      const cleanRest = (rest || '').replace(/\/+$/, '') || '';
      sanitizedUrl = `${protocol}${host}${port}${cleanRest}`;
    } else {
      try {
        const parsed = new URL(cleanUrl);
        if (parsed.username || parsed.password) {
          authConfig = {
            username: decodeURIComponent(parsed.username),
            password: decodeURIComponent(parsed.password),
          };
        }
        const cleanPath = parsed.pathname.replace(/\/+$/, '') || '';
        sanitizedUrl = `${parsed.origin}${cleanPath}${parsed.search}`;
      } catch {
        // Retain cleanUrl as-is if unparseable
      }
    }

    return new PouchDB(sanitizedUrl, {
      skip_setup: true,
      auth: authConfig?.username ? { username: authConfig.username, password: authConfig.password || '' } : undefined,
    });
  }

  private changesHandler: any = null;

  private setupChangesListener(): void {
    if (this.changesHandler && typeof this.changesHandler.cancel === 'function') {
      try {
        this.changesHandler.cancel();
      } catch {}
      this.changesHandler = null;
    }
    try {
      this.changesHandler = this.localDB
        .changes({ since: 'now', live: true, include_docs: true })
        .on('change', (change: any) => {
          this.notifyDataChange({
            id: change.id,
            doc: change.doc,
            deleted: change.deleted,
          });
        })
        .on('error', (err: any) => {
          console.warn('PouchDB changes feed error:', err);
        });
    } catch {}
  }

  public async startSync(remoteUrl: string): Promise<void> {
    if (this.isDemoMode()) {
      this.notifySyncState({
        status: 'offline',
        error: 'Cloud Sync is disabled in Demo Mode. Return to your live database first.',
      });
      return;
    }

    const cleanUrl = (remoteUrl || '').trim();
    if (!cleanUrl) {
      if (this.syncHandler) {
        this.syncHandler.cancel();
        this.syncHandler = null;
      }
      void this.removePersistedRemoteUrl();
      this.notifySyncState({ status: 'offline', remoteUrl: '', error: undefined, pendingChanges: 0 });
      return;
    }

    const targetDbName = getPerRemoteDbName(cleanUrl);
    if (this.activeDbName !== targetDbName) {
      this.notifySyncState({
        status: 'offline',
        error: `Active database '${this.activeDbName}' does not match cloud target '${targetDbName}'. Please reconnect or switch databases first.`,
      });
      return;
    }

    if (this.syncStartPromise) {
      return this.syncStartPromise;
    }
    this.syncStartPromise = this.doStartSync(cleanUrl).finally(() => {
      this.syncStartPromise = null;
    });
    return this.syncStartPromise;
  }

  private async doStartSync(remoteUrl: string): Promise<void> {
    if (this.syncHandler) {
      this.syncHandler.cancel();
      this.syncHandler = null;
    }
    this.pushError = null;
    this.pullError = null;

    if (!remoteUrl.trim()) {
      void this.removePersistedRemoteUrl();
      this.notifySyncState({ status: 'offline', remoteUrl: '', error: undefined, pendingChanges: 0 });
      return;
    }

    const cleanUrl = remoteUrl.trim();
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SYNC_URL_STORAGE_KEY, cleanUrl);
      }
    } catch {
      // Ignore localStorage failures; Android prefs/local doc remain.
    }
    await this.persistRemoteUrl(cleanUrl);

    this.notifySyncState({ status: 'connecting', remoteUrl: cleanUrl, error: undefined });

    try {
      const remoteDB = this.createRemoteDB(cleanUrl);

      this.syncHandler = PouchDB.sync(this.localDB, remoteDB, {
        live: true,
        retry: true,
        back_off_function: (delay) => (delay === 0 ? 1000 : Math.min(delay * 1.5, 10000)),
        pull: {
          heartbeat: 10000,
          batch_size: 100,
          batches_limit: 10,
        },
        push: {
          heartbeat: 10000,
          batch_size: 100,
          batches_limit: 10,
        },
      });

      // Capture push-specific replication events, errors & permission denial
      if ((this.syncHandler as any).push) {
        (this.syncHandler as any).push
          .on('change', () => {
            this.pushError = null;
          })
          .on('paused', (err: any) => {
            if (!err) {
              this.pushError = null;
              if (!this.pullError && this.currentState.status === 'error') {
                this.notifySyncState({ status: 'synced', error: undefined, lastSyncedAt: new Date().toISOString() });
              }
            }
          })
          .on('error', (err: any) => {
            console.error('PouchDB sync push error:', err);
            const msg = err?.message || String(err);
            const errMsg = err?.status === 403 || err?.status === 401
              ? `Push permission denied (${err.status}): User cannot write to remote CouchDB`
              : `Push sync error: ${msg}`;
            this.pushError = errMsg;
            this.notifySyncState({ status: 'error', error: errMsg });
          })
          .on('denied', (err: any) => {
            console.error('PouchDB sync push denied:', err);
            const errMsg = `Push Denied: ${err?.message || err || 'Write access rejected'}`;
            this.pushError = errMsg;
            this.notifySyncState({ status: 'error', error: errMsg });
          });
      }

      // Capture pull-specific replication events, errors & permission denial
      if ((this.syncHandler as any).pull) {
        (this.syncHandler as any).pull
          .on('change', () => {
            this.pullError = null;
          })
          .on('paused', (err: any) => {
            if (!err) {
              this.pullError = null;
              if (!this.pushError && this.currentState.status === 'error') {
                this.notifySyncState({ status: 'synced', error: undefined, lastSyncedAt: new Date().toISOString() });
              }
            }
          })
          .on('error', (err: any) => {
            console.error('PouchDB sync pull error:', err);
            const errMsg = `Pull sync error: ${err?.message || err}`;
            this.pullError = errMsg;
            this.notifySyncState({ status: 'error', error: errMsg });
          })
          .on('denied', (err: any) => {
            console.error('PouchDB sync pull denied:', err);
            const errMsg = `Pull Denied: ${err?.message || err || 'Read access rejected'}`;
            this.pullError = errMsg;
            this.notifySyncState({ status: 'error', error: errMsg });
          });
      }

      this.syncHandler
        .on('change', () => {
          this.pushError = null;
          this.pullError = null;
          this.notifySyncState({
            status: 'syncing',
            lastSyncedAt: new Date().toISOString(),
            error: undefined,
          });
          // Docs pulled into localDB trigger localDB.changes automatically.
          this.notifyDataChange();
          this.refreshConflicts().catch(() => {});
        })
        .on('paused', (err: any) => {
          if (err) {
            this.notifySyncState({ status: 'error', error: String(err?.message || err) });
          } else {
            const activeError = this.pushError || this.pullError;
            if (activeError) {
              this.notifySyncState({ status: 'error', error: activeError });
            } else {
              this.notifySyncState({
                status: 'synced',
                error: undefined,
                lastSyncedAt: new Date().toISOString(),
                pendingChanges: 0,
              });
              this.refreshConflicts().catch(() => {});
              void this.drainWriteQueue();
            }
          }
        })
        .on('active', () => {
          const activeError = this.pushError || this.pullError;
          if (activeError) {
            this.notifySyncState({ status: 'syncing' });
          } else {
            this.notifySyncState({ status: 'syncing', error: undefined });
          }
        })
        .on('denied', (err: any) => {
          const errMsg = 'Authentication Denied: ' + (err?.message || err || '');
          this.notifySyncState({ status: 'error', error: errMsg });
        })
        .on('error', (err: any) => {
          this.notifySyncState({ status: 'error', error: String(err?.message || err) });
        });

      void this.drainWriteQueue();
    } catch (e: any) {
      this.notifySyncState({ status: 'error', error: e.message || 'Invalid CouchDB URL' });
    }
  }

  /**
   * Probes remote CouchDB endpoint for:
   * 1. URL validity
   * 2. Read reachability and auth (via remoteDB.info())
   * 3. Write/push permissions (via test probe put & remove)
   * Returns structured diagnostic results with actionable error messages.
   */
  public async probeRemoteConnection(remoteUrl: string): Promise<{
    ok: boolean;
    error?: string;
    details?: {
      dbName?: string;
      docCount?: number;
      canRead?: boolean;
      canWrite?: boolean;
    };
  }> {
    const cleanUrl = remoteUrl?.trim();
    if (!cleanUrl) {
      return { ok: false, error: 'No CouchDB URL provided' };
    }

    let remoteDB: PouchDB.Database;
    try {
      remoteDB = this.createRemoteDB(cleanUrl);
    } catch (e: any) {
      const msg = `Invalid CouchDB URL format: ${e?.message || e}`;
      this.notifySyncState({ status: 'error', error: msg });
      return { ok: false, error: msg };
    }

    // 1. Read probe via remoteDB.info()
    let info: any;
    try {
      info = await remoteDB.info();
    } catch (readErr: any) {
      const status = readErr.status;
      let msg = readErr.message || 'Unable to connect to CouchDB';
      if (status === 401) {
        msg = 'Authentication failed (401 Unauthorized): Check CouchDB username and password';
      } else if (status === 403) {
        msg = 'Access forbidden (403 Forbidden): User lacks read permission for this database';
      } else if (status === 404) {
        msg = 'Database not found (404): The specified CouchDB database does not exist';
      } else if (String(readErr).includes('Failed to fetch') || readErr.name === 'TypeError') {
        msg = 'Network / CORS error: Unable to reach CouchDB. Ensure server is online and CORS is enabled';
      } else {
        msg = `Connection error (${status || 'network'}): ${msg}`;
      }
      this.notifySyncState({ status: 'error', error: msg });
      return {
        ok: false,
        error: msg,
        details: { canRead: false, canWrite: false },
      };
    }

    // 2. Write probe: test putting and removing a probe document
    const probeId = `probe_sync_test_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    try {
      const putRes = await remoteDB.put({
        _id: probeId,
        docType: 'probe',
        probeAt: new Date().toISOString(),
      });
      try {
        await remoteDB.remove(probeId, putRes.rev);
      } catch {
        // Non-fatal if cleanup fails as long as put succeeded
      }
    } catch (writeErr: any) {
      const status = writeErr.status;
      let msg = writeErr.message || 'Write permission test failed';
      if (status === 401 || status === 403) {
        msg = 'Write permission denied (403 Forbidden / Read-only): User cannot write or push data to this CouchDB database';
      } else {
        msg = `Write probe failed (${status || 'error'}): ${msg}`;
      }
      this.notifySyncState({ status: 'error', error: msg });
      return {
        ok: false,
        error: msg,
        details: {
          dbName: info?.db_name,
          docCount: info?.doc_count,
          canRead: true,
          canWrite: false,
        },
      };
    }

    return {
      ok: true,
      details: {
        dbName: info?.db_name,
        docCount: info?.doc_count,
        canRead: true,
        canWrite: true,
      },
    };
  }

  public stopSync(): void {
    if (this.syncHandler) {
      this.syncHandler.cancel();
      this.syncHandler = null;
    }
    this.pushError = null;
    this.pullError = null;
    void this.removePersistedRemoteUrl();
    this.notifySyncState({ status: 'offline', remoteUrl: '', error: undefined, pendingChanges: 0 });
  }

  public async syncNow(): Promise<boolean> {
    if (!this.shouldSync()) {
      let reason = `Manual sync is only available when a cloud database is active (current: '${this.activeDbName}').`;
      if (this.isDemoMode()) {
        reason = 'Sync is disabled while Demo Database is active.';
      } else {
        const saved = this.getStoredRemoteUrl();
        if (!saved || !saved.trim()) {
          reason = 'No remote CouchDB URL configured.';
        } else if (getPerRemoteDbName(saved.trim()) !== this.activeDbName) {
          reason = `Active database '${this.activeDbName}' does not match cloud target '${getPerRemoteDbName(saved.trim())}'. Reconnect or switch databases first.`;
        }
      }
      this.notifySyncState({
        status: 'offline',
        error: reason,
      });
      return false;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.notifySyncState({
        status: 'offline',
        error: 'Cannot sync: Device is offline. Please check your internet connection.',
      });
      return false;
    }

    const savedRemote = this.getStoredRemoteUrl();
    if (savedRemote) {
      this.notifySyncState({ status: 'syncing' });
      try {
        const remoteDB = this.createRemoteDB(savedRemote);
        await PouchDB.replicate(remoteDB, this.localDB, { batch_size: 100 });
        await PouchDB.replicate(this.localDB, remoteDB, { batch_size: 100 });
        this.pushError = null;
        this.pullError = null;
        const now = new Date().toISOString();
        this.notifySyncState({
          status: 'synced',
          lastSyncedAt: now,
          error: undefined,
          pendingChanges: 0,
        });
        this.notifyDataChange();
        await this.refreshConflicts().catch(() => {});
        void this.drainWriteQueue();
        return true;
      } catch (err: any) {
        console.warn('Manual syncNow error:', err);
        this.notifySyncState({
          status: 'error',
          error: err?.message || 'Sync failed',
        });
        this.notifyDataChange();
        return false;
      }
    } else {
      this.notifySyncState({
        status: 'offline',
        error: undefined,
        pendingChanges: 0,
      });
      return false;
    }
  }

  // --- Document CRUD Operations with Document Type Prefixes ---

  private isDocDivergent(a: any, b: any): boolean {
    return isDocDivergent(a, b);
  }

  private hasOnlyDerivedDivergence(a: any, b: any): boolean {
    return hasOnlyDerivedDivergence(a, b);
  }

  public async retryWriteQueueNow(): Promise<void> {
    makeAllWritesDue(this.activeDbName);
    await this.drainWriteQueue();
    this.notifySyncState();
  }

  /**
   * Non-destructive health probe: write, read and remove a throwaway document.
   * A wedged IndexedDB makes this hang, which is exactly what we want to detect.
   */
  private async probeLocalDb(ms: number = 3000): Promise<boolean> {
    const probeId = `health:probe-${Date.now()}`;
    try {
      await withTimeout(
        (async () => {
          await this.localDB.put({ _id: probeId, docType: 'health', at: new Date().toISOString() });
          const doc = await this.localDB.get(probeId);
          await this.localDB.remove(doc);
        })(),
        ms,
        'local DB health probe',
      );
      return true;
    } catch {
      return false;
    }
  }

  /** Factory for the local handle; overridable in tests. */
  protected createLocalDb(
    name: string = this.activeDbName,
    epoch: number = this.localDbEpoch,
  ): PouchDB.Database {
    return new PouchDB(PouchService.physicalDbName(name, epoch), { auto_compaction: true });
  }

  /**
   * Closes the handle so any pending/abandoned IndexedDB transactions are aborted,
   * then opens a fresh one.
   */
  private async reopenLocalDb(closeMs: number = DEFAULT_REPAIR_TIMEOUTS.closeMs): Promise<void> {
    try {
      await withTimeout(this.localDB.close(), closeMs, 'close');
    } catch {
      // close() can hang on a wedged store; open a new handle regardless
    }
    this.localDB = this.createLocalDb(this.activeDbName);
  }

  /**
   * Releases every live handle on the local database (sync handler + live changes
   * feed). The changes feed holds an open IndexedDB connection, which blocks
   * `deleteDatabase` — so it must be cancelled before any rebuild.
   */
  private releaseLocalHandles(): void {
    try {
      this.syncHandler?.cancel();
    } catch {
      // ignore
    }
    this.syncHandler = null;
    try {
      this.changesHandler?.cancel();
    } catch {
      // ignore
    }
    this.changesHandler = null;
  }

  /**
   * Deletes the local replica. Tries PouchDB.destroy() first, then falls back to a
   * raw IndexedDB delete, which can still succeed when destroy() is blocked by a
   * stuck connection.
   */
  private async destroyLocalDb(
    closeMs: number = DEFAULT_REPAIR_TIMEOUTS.closeMs,
    destroyMs: number = DEFAULT_REPAIR_TIMEOUTS.destroyMs,
  ): Promise<boolean> {
    this.releaseLocalHandles();
    try {
      await withTimeout(this.localDB.close(), closeMs, 'close');
    } catch (err: any) {
      console.warn('[PouchDB] close() during repair:', err?.message || String(err));
    }
    try {
      await withTimeout(this.localDB.destroy(), destroyMs, 'destroy');
      return true;
    } catch (err: any) {
      console.warn('[PouchDB] destroy() failed, falling back to IndexedDB delete:', err?.message || String(err));
    }
    if (typeof indexedDB === 'undefined') return false;
    const physicalName = PouchService.physicalDbName(this.activeDbName, this.localDbEpoch);
    try {
      return await withTimeout(
        new Promise<boolean>((resolve) => {
          let settled = false;
          const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            resolve(ok);
          };
          const req = indexedDB.deleteDatabase(physicalName);
          req.onsuccess = () => finish(true);
          req.onerror = () => finish(false);
          // Another connection is still open. Do not claim success: the old data
          // would survive and the store stays wedged. Retry once after a pause.
          req.onblocked = () => {
            console.warn('[PouchDB] IndexedDB delete blocked by an open connection.');
            setTimeout(() => {
              try {
                const retry = indexedDB.deleteDatabase(physicalName);
                retry.onsuccess = () => finish(true);
                retry.onerror = () => finish(false);
                retry.onblocked = () => finish(false);
              } catch {
                finish(false);
              }
            }, 1500);
          };
        }),
        destroyMs,
        'indexedDB.deleteDatabase',
      );
    } catch (err: any) {
      console.warn('[PouchDB] IndexedDB delete failed:', err?.message || String(err));
      return false;
    }
  }

  /**
   * Pull-only restore of the local replica from the cloud database. Pushing is
   * handled afterwards by the normal write-queue drain, which preserves revs.
   */
  private async pullFromRemote(restoreMs: number = DEFAULT_REPAIR_TIMEOUTS.restoreMs): Promise<boolean> {
    if (!this.shouldSync()) return false;
    const savedRemote = this.getStoredRemoteUrl();
    if (!savedRemote) return false;
    try {
      const remoteDB = this.createRemoteDB(savedRemote);
      await withTimeout(PouchDB.replicate(remoteDB, this.localDB, { batch_size: 100 }), restoreMs, 'restore replication');
      return true;
    } catch (err) {
      console.warn('[PouchDB] Restore replication failed:', err);
      return false;
    }
  }

  /**
   * Repairs a wedged local PouchDB/IndexedDB store, then replays the write queue.
   *
   * Escalates in two tiers:
   *   1. Close + reopen the handle (aborts abandoned transactions).
   *   2. Destroy and rebuild the replica, then pull the authoritative state back
   *      down from CouchDB. The write queue is preserved and replayed afterwards,
   *      so local edits that never reached the cloud are still applied.
   */
  public async repairLocalDatabase(
    opts: Partial<RepairTimeouts> = {},
  ): Promise<{ ok: boolean; rebuilt: boolean; pending: number }> {
    const t: RepairTimeouts = { ...DEFAULT_REPAIR_TIMEOUTS, ...opts };
    this.isDrainingWriteQueue = true; // hold the drain off while we operate
    this.writeQueueBreakerTripped = false;
    try {
      if (this.writeQueueTimer) {
        clearTimeout(this.writeQueueTimer);
        this.writeQueueTimer = null;
      }
      this.notifySyncState({ status: 'connecting' });

      let healthy = await this.probeLocalDb(t.probeMs);

      // Tier 1: drop the handle so abandoned IndexedDB transactions are aborted.
      if (!healthy) {
        await this.reopenLocalDb(t.closeMs);
        healthy = await this.probeLocalDb(t.probeMs);
      }

      // Tier 2: the store itself is unusable. Rebuild it and restore from cloud.
      let rebuilt = false;
      if (!healthy) {
        console.warn('[PouchDB] Local database unresponsive; rebuilding replica.');
        const destroyed = await this.destroyLocalDb(t.closeMs, t.destroyMs);
        if (!destroyed) {
          // The replica cannot even be deleted because the handle will not close.
          // Abandon it in place and move to a fresh physical IndexedDB name. The
          // logical name — and therefore the write queue — is unchanged.
          this.localDbEpoch += 1;
          PouchService.persistLocalDbEpoch(this.activeDbName, this.localDbEpoch);
          console.warn(
            `[PouchDB] Replica could not be deleted; switching to fresh physical database (epoch ${this.localDbEpoch}).`,
          );
        }
        this.localDB = this.createLocalDb();
        if (this.shouldSync()) {
          const restored = await this.pullFromRemote(t.restoreMs);
          if (!restored) {
            console.warn(
              '[PouchDB] Replica rebuilt but cloud restore did not complete; the next sync will refill it.',
            );
          }
        }
        rebuilt = true;
        healthy = await this.probeLocalDb(t.probeMs);
        console.warn(
          `[PouchDB] Rebuild complete deleted=${destroyed} healthy=${healthy} sync=${this.shouldSync()}`,
        );
      }

      console.warn(
        `[PouchDB] Repair finished healthy=${healthy} rebuilt=${rebuilt} pending=${readQueue(this.activeDbName).length}`,
      );
      return { ok: healthy, rebuilt, pending: readQueue(this.activeDbName).length };
    } finally {
      this.isDrainingWriteQueue = false;
      this.writeQueueBreakerTripped = false;
      makeAllWritesDue(this.activeDbName);
      // destroyLocalDb() cancels the live changes feed; restore it so UI updates resume.
      this.setupChangesListener();
      const storedUrl = this.getStoredRemoteUrl();
      if (this.shouldSync() && storedUrl) {
        this.notifySyncState({ status: 'syncing' });
        void this.startSync(storedUrl);
      } else {
        this.notifySyncState({ status: 'offline' });
      }
      void this.drainWriteQueue();
    }
  }

  public async resetLocalDbAndRetry(): Promise<void> {
    await this.repairLocalDatabase();
  }

  private async drainWriteQueue(): Promise<void> {
    if (this.isDrainingWriteQueue) return;
    if (this.isDemoMode()) return;

    this.isDrainingWriteQueue = true;
    try {
      const due = getDueWrites(this.activeDbName);
      if (due.length === 0) {
        this.notifySyncState();
        return;
      }

      // Consecutive timeouts mean the local store is wedged, not that individual
      // documents are bad. Stop early instead of burning 5s per entry for minutes.
      let consecutiveTimeouts = 0;
      const MAX_CONSECUTIVE_TIMEOUTS = 5;

      for (const entry of due) {
        const entryKey = entry.key || `${entry.op}:${entry.type}:${entry.id}`;
        try {
          const work =
            entry.op === 'PUT'
              ? this.persistDoc(entry.type, entry.doc as any)
              : this.persistDelete(entry.type, entry.id);
          await withTimeout(work, this.writeQueueEntryTimeoutMs, 'write queue persist');
          consecutiveTimeouts = 0;
          this.writeQueueBreakerTripped = false;
          removeWrite(this.activeDbName, entryKey);
        } catch (err: any) {
          const isTimeout = /timed out/i.test(err?.message || '');
          const is409 = err && (err.status === 409 || err.name === 'conflict');
          if (is409) {
            removeWrite(this.activeDbName, entryKey);
            continue;
          }
          if (isTimeout) {
            consecutiveTimeouts += 1;
          } else {
            consecutiveTimeouts = 0;
            console.warn(
              `[PouchDB] Write queue entry failed (${entry.type}/${entry.id}):`,
              err?.message || String(err),
            );
          }
          recordFailure(this.activeDbName, entryKey, err?.message || String(err));

          if (consecutiveTimeouts >= MAX_CONSECUTIVE_TIMEOUTS) {
            this.writeQueueBreakerTripped = true;
            console.warn(
              '[PouchDB] Local store appears unresponsive ' +
                `(${consecutiveTimeouts} consecutive timeouts); pausing drain. ` +
                'Run "Repair sync" from Settings to rebuild the local replica.',
            );
            break;
          }
        }
      }
      this.notifySyncState({ pendingChanges: readQueue(this.activeDbName).length });
    } catch (drainErr) {
      console.warn('[PouchDB] Write queue drain error:', drainErr);
    } finally {
      this.isDrainingWriteQueue = false;
      this.scheduleWriteQueueDrain();
    }
  }

  private scheduleWriteQueueDrain(): void {
    if (this.writeQueueTimer) {
      clearTimeout(this.writeQueueTimer);
      this.writeQueueTimer = null;
    }
    if (this.isDemoMode()) return;

    const queue = readQueue(this.activeDbName);
    if (queue.length === 0) return;

    const now = Date.now();
    const earliest = Math.min(...queue.map((e) => e.nextAttemptAt));
    // A tripped breaker means the store is wedged; retrying every few seconds just
    // churns IndexedDB. Back off hard until the user repairs or the app restarts.
    const delay = this.writeQueueBreakerTripped
      ? 60000
      : Math.max(500, Math.min(30000, earliest - now));

    this.writeQueueTimer = setTimeout(() => {
      this.writeQueueTimer = null;
      void this.drainWriteQueue();
    }, delay);
  }

  private async persistDoc<T extends { id?: string; code?: string }>(type: string, doc: T): Promise<void> {
    const rawId = (doc as any).id || (doc as any).code;
    const docId = `${type}:${rawId}`;
    const tombstoneId = `tombstone:${type}:${rawId}`;

    // Clear any existing tombstone in PouchDB so entity is live
    try {
      const existingTomb = await this.localDB.get(tombstoneId);
      await this.localDB.remove(existingTomb);
    } catch (e: any) {
      if (e?.status !== 404) {
        // Ignore
      }
    }

    let rev: string | undefined;
    try {
      const existing = await this.localDB.get(docId);
      rev = existing._rev;
    } catch (e: any) {
      if (e?.status !== 404) throw e;
    }

    // Strip legacy underscore-prefixed paise markers: PouchDB/CouchDB reject any
    // `_`-prefixed member that is not a known special field ("Bad special document member").
    const { __paiseSchema: _legacyPaiseSchema, __paiseKind: _legacyPaiseKind, ...cleanDoc } =
      doc as Record<string, unknown>;
    try {
      await this.localDB.put({
        ...cleanDoc,
        _id: docId,
        _rev: rev,
        docType: type,
        syncedAt: new Date().toISOString(),
      });
    } catch (putErr: any) {
      if (putErr && (putErr.status === 409 || putErr.name === 'conflict')) {
        // 409 conflict: NEVER blind-overwrite latest revision!
        try {
          const latest = (await this.localDB.get(docId)) as any;
          if (!latest) {
            return;
          }
          if (!this.isDocDivergent(doc, latest)) {
            // Stored doc already satisfies the write; ignore without raising a conflict
            console.debug(`[persistDoc] 409 on ${docId} resolved: stored doc already identical`);
            return;
          }

          if (this.hasOnlyDerivedDivergence(doc, latest)) {
            // Stored revision is authoritative; derived/volatile fields will be recomputed
            const ignoredDiffs = getDerivedDivergenceFields(doc, latest);
            console.debug(
              `[persistDoc] Ignoring 409 conflict on ${docId}: divergence only in derived/volatile fields (${ignoredDiffs.join(', ')})`
            );
            return;
          }

          // Real user-visible divergence: enqueue conflict into visible queue; preserve both revisions
          const conflictId = `${docId}#409-${Date.now()}`;
          const conflict: SyncConflict = {
            id: conflictId,
            docId,
            docType: type,
            entityId: (doc as any).id || (doc as any).code || docId,
            winningRev: latest._rev,
            conflictingRev: 'local-409',
            winningDoc: latest,
            conflictingDoc: doc,
            detectedAt: new Date().toISOString(),
          };
          this.explicitConflicts.set(conflict.id, conflict);
          await this.refreshConflicts();
        } catch (fetchErr) {
          console.warn(`Error handling 409 conflict for ${docId}:`, fetchErr);
        }
        return;
      } else {
        throw putErr;
      }
    }

    this.notifyDataChange({
      id: docId,
      doc: { ...doc, docType: type },
      deleted: false,
    });
    this.notifySyncState({
      pendingChanges: (this.currentState.pendingChanges || 0) + 1,
    });
    this.scheduleConflictSweep();
  }

  public async putDoc<T extends { id?: string; code?: string }>(type: string, doc: T): Promise<void> {
    const rawId = (doc as any).id || (doc as any).code;
    const docId = `${type}:${rawId}`;
    try {
      await this.persistDoc(type, doc as any);
    } catch (e: any) {
      console.error(`PouchDB putDoc error [${docId}]:`, e);
      const is409 = e && (e.status === 409 || e.name === 'conflict');
      if (!is409) {
        enqueueWrite(this.activeDbName, {
          op: 'PUT',
          type,
          id: rawId,
          doc,
          error: e?.message || String(e),
        });
        this.scheduleWriteQueueDrain();
      }
      this.notifySyncState({
        status: 'error',
        error: `Database write failure [${docId}]: ${e?.message || e}`,
      });
      throw e;
    }
  }

  private async persistDelete(type: string, id: string): Promise<void> {
    const docId = `${type}:${id}`;
    const tombstoneId = `tombstone:${type}:${id}`;
    const now = new Date().toISOString();

    // 1. Write replicated tombstone document so deletions propagate across all replicas
    let tombRev: string | undefined;
    const MAX_409_ATTEMPTS = 3;
    for (let attempt = 1; attempt <= MAX_409_ATTEMPTS; attempt++) {
      let tombRev: string | undefined;
      try {
        const existingTomb = await this.localDB.get(tombstoneId);
        tombRev = existingTomb._rev;
      } catch (e: any) {
        if (e?.status !== 404) throw e;
      }

      try {
        await this.localDB.put({
          _id: tombstoneId,
          _rev: tombRev,
          docType: 'tombstone',
          targetType: type,
          targetId: id,
          deletedAt: now,
          syncedAt: now,
        });
        break;
      } catch (e: any) {
        const is409 = e && (e.status === 409 || e.name === 'conflict');
        if (!is409 || attempt === MAX_409_ATTEMPTS) {
          throw e;
        }
      }
    }

    // 2. Remove primary document from local PouchDB (retry on 409 with fresh _rev)
    for (let attempt = 1; attempt <= MAX_409_ATTEMPTS; attempt++) {
      try {
        const existing = await this.localDB.get(docId);
        await this.localDB.remove(existing);
        break;
      } catch (e: any) {
        if (e?.status === 404) break;
        const is409 = e && (e.status === 409 || e.name === 'conflict');
        if (!is409 || attempt === MAX_409_ATTEMPTS) {
          throw e;
        }
      }
    }

    this.notifyDataChange({
      id: docId,
      deleted: true,
    });
    this.notifySyncState({
      pendingChanges: (this.currentState.pendingChanges || 0) + 1,
    });
    this.scheduleConflictSweep();
  }

  public async deleteDoc(type: string, id: string): Promise<void> {
    const docId = `${type}:${id}`;
    try {
      await this.persistDelete(type, id);
    } catch (e: any) {
      console.warn(`PouchDB deleteDoc failed [${docId}], enqueueing delete retry:`, e);
      enqueueWrite(this.activeDbName, {
        op: 'DELETE',
        type,
        id,
        error: e?.message || String(e),
      });
      this.scheduleWriteQueueDrain();
      this.notifySyncState({
        status: 'error',
        error: `Database delete failure [${docId}]: ${e?.message || e}`,
      });
      throw e;
    }
  }

  /**
   * Strict document write for backup restore:
   * - Clears tombstone
   * - Resolves 409 conflicts by fetching latest _rev and overwriting (restore wins)
   * - Rethrows any errors so the caller can safely roll back
   */
  public async putDocStrict<T extends { id?: string }>(type: string, doc: T): Promise<void> {
    const rawId = (doc as any).id || (type === 'company' ? 'COMP-001' : type === 'settings' ? 'app_settings' : 'doc');
    const docId = `${type}:${rawId}`;
    const tombstoneId = `tombstone:${type}:${rawId}`;

    // 1. Clear any existing tombstone in PouchDB so entity is live
    try {
      const existingTomb = await this.localDB.get(tombstoneId);
      await this.localDB.remove(existingTomb);
    } catch (e: any) {
      if (e.status !== 404) {
        try {
          const freshTomb = await this.localDB.get(tombstoneId);
          await this.localDB.remove(freshTomb);
        } catch (_tombErr: any) {
          // ignore
        }
      }
    }

    // 2. Fetch existing document revision if present
    let rev: string | undefined;
    try {
      const existing = await this.localDB.get(docId);
      rev = existing._rev;
    } catch (e: any) {
      if (e.status !== 404) throw e;
    }

    // 3. Put document, resolving 409 conflicts by overwriting with latest revision
    try {
      await this.localDB.put({
        ...doc,
        id: rawId,
        _id: docId,
        _rev: rev,
        docType: type,
        syncedAt: new Date().toISOString(),
      });
    } catch (putErr: any) {
      if (putErr && putErr.status === 409) {
        const latest = (await this.localDB.get(docId)) as any;
        await this.localDB.put({
          ...doc,
          id: rawId,
          _id: docId,
          _rev: latest._rev,
          docType: type,
          syncedAt: new Date().toISOString(),
        });
      } else {
        throw putErr;
      }
    }

    this.notifyDataChange({
      id: docId,
      doc: { ...doc, id: rawId, docType: type },
      deleted: false,
    });
    this.refreshConflicts().catch(() => {});
  }

  /**
   * Strict document deletion for backup restore (REPLACE mode stale document removal):
   * - Writes tombstone with 409 resolution
   * - Removes primary document
   * - Rethrows any errors so the caller can safely roll back
   */
  public async deleteDocStrict(type: string, id: string): Promise<void> {
    const docId = `${type}:${id}`;
    const tombstoneId = `tombstone:${type}:${id}`;
    const now = new Date().toISOString();

    // 1. Write replicated tombstone document so deletions propagate across all replicas
    let tombRev: string | undefined;
    try {
      const existingTomb = await this.localDB.get(tombstoneId);
      tombRev = existingTomb._rev;
    } catch (e: any) {
      if (e.status !== 404) throw e;
    }

    try {
      await this.localDB.put({
        _id: tombstoneId,
        _rev: tombRev,
        docType: 'tombstone',
        targetType: type,
        targetId: id,
        deletedAt: now,
        syncedAt: now,
      });
    } catch (putErr: any) {
      if (putErr && putErr.status === 409) {
        const latestTomb = await this.localDB.get(tombstoneId);
        await this.localDB.put({
          _id: tombstoneId,
          _rev: latestTomb._rev,
          docType: 'tombstone',
          targetType: type,
          targetId: id,
          deletedAt: now,
          syncedAt: now,
        });
      } else {
        throw putErr;
      }
    }

    // 2. Remove primary document from local PouchDB
    try {
      const existing = await this.localDB.get(docId);
      await this.localDB.remove(existing);
    } catch (e: any) {
      if (e.status !== 404) throw e;
    }

    this.notifyDataChange({
      id: docId,
      deleted: true,
    });
    this.refreshConflicts().catch(() => {});
  }

  public async getAllTombstones(): Promise<ReplicatedTombstone[]> {
    try {
      const res = await this.localDB.allDocs({
        include_docs: true,
        startkey: 'tombstone:',
        endkey: 'tombstone:\ufff0',
      });
      return res.rows.map((r) => r.doc as any).filter((d) => d && d.docType === 'tombstone');
    } catch (e) {
      console.error('Error fetching tombstones from PouchDB:', e);
      return [];
    }
  }

  public async getAllDocsWithMeta<T>(
    type: string
  ): Promise<Array<T & { _id: string; _rev: string; _conflicts?: string[]; docType?: string; isDeleted?: boolean; deletedAt?: string; syncedAt?: string }>> {
    try {
      const res = await this.localDB.allDocs({
        include_docs: true,
        conflicts: true,
        startkey: `${type}:`,
        endkey: `${type}:\ufff0`,
      });
      return res.rows.map((r) => r.doc as any).filter(Boolean);
    } catch (e) {
      console.error(`PouchDB getAllDocsWithMeta error [${type}]:`, e);
      return [];
    }
  }

  public async getAllDocs<T>(type: string): Promise<T[]> {
    try {
      const docs = await this.getAllDocsWithMeta<T>(type);
      return docs.map(({ _id, _rev, _conflicts, docType, syncedAt, ...data }) => data as unknown as T);
    } catch (e) {
      console.error(`PouchDB getAllDocs error [${type}]:`, e);
      return [];
    }
  }

  private scheduleConflictSweep(): void {
    if (this.conflictSweepTimer) {
      clearTimeout(this.conflictSweepTimer);
    }
    this.conflictSweepTimer = setTimeout(() => {
      this.conflictSweepTimer = null;
      void this.refreshConflicts().catch(() => {});
    }, CONFLICT_SWEEP_DEBOUNCE_MS);
  }

  private buildRevisionChain(doc: Record<string, unknown>): string[] {
    const revisions = doc._revisions as { start?: number; ids?: string[] } | undefined;
    if (!revisions || typeof revisions.start !== 'number' || !Array.isArray(revisions.ids)) {
      return [];
    }
    return revisions.ids.map((id, idx) => `${revisions.start! - idx}-${id}`);
  }

  private async fetchCommonAncestor(
    docId: string,
    winningRev: string,
    losingRev: string
  ): Promise<Record<string, unknown> | null> {
    try {
      const winWithRevs = (await this.localDB.get(docId, {
        rev: winningRev,
        revs: true,
      })) as unknown as Record<string, unknown>;
      const loseWithRevs = (await this.localDB.get(docId, {
        rev: losingRev,
        revs: true,
      })) as unknown as Record<string, unknown>;

      const winChain = this.buildRevisionChain(winWithRevs);
      const loseSet = new Set(this.buildRevisionChain(loseWithRevs));
      const ancestorRev = winChain.find((rev) => loseSet.has(rev));
      if (!ancestorRev) return null;

      const ancestorDoc = (await this.localDB.get(docId, {
        rev: ancestorRev,
      })) as unknown as Record<string, unknown>;
      return ancestorDoc || null;
    } catch {
      return null;
    }
  }

  private async runConflictSweep(): Promise<{ purged: number; merged: number; conflicts: SyncConflict[] }> {
    if (this.conflictSweepPromise) {
      return this.conflictSweepPromise;
    }

    this.conflictSweepPromise = (async () => {
      let purged = 0;
      let merged = 0;
      const conflicts: SyncConflict[] = [];
      const isRedundantBranch = (a: unknown, b: unknown): boolean =>
        !isDocDivergent(a, b) || this.hasOnlyDerivedDivergence(a, b);

      try {
        const res = await this.localDB.allDocs({
          include_docs: true,
          conflicts: true,
        });

        for (const row of res.rows) {
          let doc = row.doc as (Record<string, unknown> & { _rev: string; _conflicts?: string[]; _deleted?: boolean }) | undefined;
          if (doc && Array.isArray(doc._conflicts) && doc._conflicts.length > 0) {
            const colonIdx = row.id.indexOf(':');
            const docType = colonIdx !== -1 ? row.id.substring(0, colonIdx) : 'unknown';
            const entityId = colonIdx !== -1 ? row.id.substring(colonIdx + 1) : row.id;
            const skipSafeMerge =
              docType === 'audit_log' ||
              docType === 'tombstone' ||
              doc._deleted === true;

            for (const conflictRev of doc._conflicts) {
              try {
                const losingDoc = (await this.localDB.get(row.id, {
                  rev: conflictRev,
                })) as unknown as Record<string, unknown> & { _deleted?: boolean };

                if (isRedundantBranch(doc, losingDoc)) {
                  await this.localDB.remove(row.id, conflictRev);
                  purged += 1;
                  console.info(
                    `[PouchDB] Auto-cleared redundant conflict revision ${conflictRev} on ${row.id} (derived/volatile fields only)`
                  );
                  continue;
                }

                let ancestorDoc: Record<string, unknown> | null = null;
                let conflictingFields: string[] | undefined;
                if (!skipSafeMerge && losingDoc._deleted !== true) {
                  ancestorDoc = await this.fetchCommonAncestor(
                    row.id,
                    doc._rev,
                    conflictRev
                  );
                }

                if (
                  SAFE_THREE_WAY_MERGE_ENABLED &&
                  !skipSafeMerge &&
                  losingDoc._deleted !== true &&
                  ancestorDoc &&
                  ancestorDoc._deleted !== true
                ) {
                  const mergeResult = threeWayMerge(ancestorDoc, doc, losingDoc);
                  if (mergeResult.merged) {
                    const docToPut: Record<string, unknown> = {
                      ...mergeResult.merged,
                      _id: row.id,
                      _rev: doc._rev,
                      syncedAt: new Date().toISOString(),
                    };
                    const putRes = await this.localDB.put(docToPut);
                    await this.localDB.remove(row.id, conflictRev);
                    doc = {
                      ...docToPut,
                      _rev: putRes.rev,
                      _conflicts: doc._conflicts,
                    };
                    merged += 1;
                    console.info(
                      `[PouchDB] Auto-merged conflict revision ${conflictRev} on ${row.id} (merged fields: ${mergeResult.mergedFields.join(', ') || 'none'})`
                    );
                    continue;
                  }
                  conflictingFields = mergeResult.conflictingFields;
                }

                // Read-only triage classification for kept conflicts (no PouchDB writes)
                const triage = classifyConflict(
                  ancestorDoc,
                  doc,
                  losingDoc,
                  conflictingFields
                );

                conflicts.push({
                  id: `${row.id}#${conflictRev}`,
                  docId: row.id,
                  docType,
                  entityId,
                  winningRev: doc._rev,
                  conflictingRev: conflictRev,
                  winningDoc: doc,
                  conflictingDoc: losingDoc,
                  triageClass: triage.triageClass,
                  ...(triage.conflictingFields.length > 0
                    ? { conflictingFields: triage.conflictingFields }
                    : {}),
                  detectedAt: new Date().toISOString(),
                });
              } catch (err) {
                console.warn(
                  `[PouchDB] Failed to inspect/purge conflict rev ${conflictRev} for ${row.id}:`,
                  err
                );
              }
            }
          }
        }
      } catch (err) {
        console.error('Error fetching/sweeping conflicts from PouchDB:', err);
      }

      for (const [key, explicitConflict] of Array.from(this.explicitConflicts.entries())) {
        try {
          if (
            explicitConflict.winningDoc &&
            explicitConflict.conflictingDoc &&
            isRedundantBranch(
              explicitConflict.winningDoc,
              explicitConflict.conflictingDoc
            )
          ) {
            this.explicitConflicts.delete(key);
            purged += 1;
            console.info(
              `[PouchDB] Auto-cleared redundant explicit conflict ${explicitConflict.id} (derived/volatile fields only)`
            );
          } else {
            const triage = classifyConflict(
              null,
              explicitConflict.winningDoc,
              explicitConflict.conflictingDoc,
              explicitConflict.conflictingFields
            );
            conflicts.push({
              ...explicitConflict,
              triageClass: explicitConflict.triageClass ?? triage.triageClass,
              ...(explicitConflict.conflictingFields?.length
                ? { conflictingFields: explicitConflict.conflictingFields }
                : triage.conflictingFields.length > 0
                ? { conflictingFields: triage.conflictingFields }
                : {}),
            });
          }
        } catch (err) {
          console.warn(
            `[PouchDB] Failed to inspect explicit conflict ${explicitConflict.id}:`,
            err
          );
          conflicts.push(explicitConflict);
        }
      }

      if (purged > 0) {
        this.autoResolvedConflictCount += purged;
      }
      if (merged > 0) {
        this.autoMergedConflictCount += merged;
      }

      return { purged, merged, conflicts };
    })().finally(() => {
      this.conflictSweepPromise = null;
    });

    return this.conflictSweepPromise;
  }

  public async purgeRedundantConflicts(): Promise<number> {
    if (this.conflictSweepTimer) {
      clearTimeout(this.conflictSweepTimer);
      this.conflictSweepTimer = null;
    }
    const { purged } = await this.runConflictSweep();
    return purged;
  }

  public async getConflicts(): Promise<SyncConflict[]> {
    if (this.conflictSweepTimer) {
      clearTimeout(this.conflictSweepTimer);
      this.conflictSweepTimer = null;
    }
    const { conflicts } = await this.runConflictSweep();
    return conflicts;
  }

  public async refreshConflicts(): Promise<SyncConflict[]> {
    const conflicts = await this.getConflicts();
    this.notifySyncState({
      conflicts,
      conflictsCount: conflicts.length,
      triageCounts: computeTriageCounts(conflicts),
      autoResolvedConflicts: this.autoResolvedConflictCount,
      autoMergedConflicts: this.autoMergedConflictCount,
    });
    return conflicts;
  }

  public addExplicitConflict(conflict: SyncConflict): void {
    this.explicitConflicts.set(conflict.id, conflict);
    this.refreshConflicts().catch(() => {});
  }

  public removeExplicitConflict(conflictId: string): void {
    this.explicitConflicts.delete(conflictId);
    this.refreshConflicts().catch(() => {});
  }

  public async resolveConflict(
    docId: string,
    choice: ConflictResolutionChoice,
    options?: { winningRev?: string; conflictingRev?: string }
  ): Promise<void> {
    // Policy gate: manual, single-document resolution only. Runs before the
    // try block so violations reject instead of being logged and swallowed.
    assertManualConflictResolution(docId, choice);
    try {
      // 1. Check if docId or conflict id is in explicitConflicts
      let explicitKey: string | undefined;
      for (const [key, c] of this.explicitConflicts.entries()) {
        if (
          key === docId ||
          c.id === docId ||
          c.docId === docId ||
          (options?.conflictingRev && c.conflictingRev === options.conflictingRev)
        ) {
          explicitKey = key;
          break;
        }
      }

      if (explicitKey) {
        const conflict = this.explicitConflicts.get(explicitKey)!;
        if (choice === 'keep_conflicting') {
          // Promote conflicting doc to PouchDB
          const existing = (await this.localDB.get(conflict.docId).catch(() => undefined)) as any;
          const { _id, _rev, _conflicts, ...content } = conflict.conflictingDoc;
          await this.localDB.put({
            ...content,
            _id: conflict.docId,
            _rev: existing?._rev,
            syncedAt: new Date().toISOString(),
          });
        }
        this.explicitConflicts.delete(explicitKey);
      } else {
        // 2. Native PouchDB revision conflict
        const existing = (await this.localDB.get(docId, { conflicts: true })) as any;
        const conflicts: string[] = existing._conflicts || [];
        const conflictRev = options?.conflictingRev || (conflicts.length > 0 ? conflicts[0] : undefined);

        if (choice === 'keep_conflicting' && conflictRev) {
          const conflictDoc = (await this.localDB.get(docId, { rev: conflictRev })) as any;
          const { _id, _rev, _conflicts, ...content } = conflictDoc;
          await this.localDB.put({
            ...content,
            _id: docId,
            _rev: existing._rev,
            syncedAt: new Date().toISOString(),
          });
          await this.localDB.remove(docId, conflictRev);
        } else {
          // 'keep_winning'
          if (conflictRev) {
            await this.localDB.remove(docId, conflictRev);
          } else {
            for (const cRev of conflicts) {
              await this.localDB.remove(docId, cRev);
            }
          }
        }
      }

      await this.refreshConflicts();
      this.notifyDataChange({ id: docId });
    } catch (e) {
      console.error(`Error resolving conflict for ${docId}:`, e);
      throw e;
    }
  }

  public async migrateFromLocalStorage(data: {
    company: CompanyProfile;
    parties: Party[];
    items: InventoryItem[];
    invoices: Invoice[];
    purchases: PurchaseBill[];
    expenses: Expense[];
    adjustments: StockAdjustment[];
    vouchers: Voucher[];
    bankAccounts?: any[];
    cashBankTxns?: any[];
  }): Promise<void> {
    const isMigrated = typeof localStorage !== 'undefined' ? localStorage.getItem('pouchdb_initial_migrated') : null;
    if (isMigrated) return;

    try {
      const docs: any[] = [];
      const timestamp = new Date().toISOString();

      if (data.company) {
        docs.push({ ...data.company, _id: `company:${data.company.id || 'COMP-001'}`, docType: 'company', syncedAt: timestamp });
      }
      data.parties.forEach((p) => docs.push({ ...p, _id: `party:${p.id}`, docType: 'party', syncedAt: timestamp }));
      data.items.forEach((i) => docs.push({ ...i, _id: `item:${i.id}`, docType: 'item', syncedAt: timestamp }));
      data.invoices.forEach((inv) => docs.push({ ...inv, _id: `invoice:${inv.id}`, docType: 'invoice', syncedAt: timestamp }));
      data.purchases.forEach((pur) => docs.push({ ...pur, _id: `purchase:${pur.id}`, docType: 'purchase', syncedAt: timestamp }));
      data.expenses.forEach((exp) => docs.push({ ...exp, _id: `expense:${exp.id}`, docType: 'expense', syncedAt: timestamp }));
      data.adjustments.forEach((adj) => docs.push({ ...adj, _id: `adjustment:${adj.id}`, docType: 'adjustment', syncedAt: timestamp }));
      data.vouchers.forEach((v) => docs.push({ ...v, _id: `voucher:${v.id}`, docType: 'voucher', syncedAt: timestamp }));
      if (data.bankAccounts) {
        data.bankAccounts.forEach((b) => docs.push({ ...b, _id: `bank_account:${b.id}`, docType: 'bank_account', syncedAt: timestamp }));
      }
      if (data.cashBankTxns) {
        data.cashBankTxns.forEach((t) => docs.push({ ...t, _id: `cash_bank_txn:${t.id}`, docType: 'cash_bank_txn', syncedAt: timestamp }));
      }

      if (docs.length > 0) {
        await this.localDB.bulkDocs(docs);
      }
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('pouchdb_initial_migrated', 'true');
      }
    } catch (e) {
      console.error('PouchDB initial migration error:', e);
    }
  }
}

export const pouch = new PouchService();
