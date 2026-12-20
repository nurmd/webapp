/**
 * src/core/sync/threeWayMerge.ts
 *
 * Pure, safe three-way merge engine for PouchDB document conflicts.
 *
 * Guarantees:
 * - Never discards a non-derived business change from either branch.
 * - Returns `merged: null` whenever any non-derived field conflicts.
 * - Compares arrays as whole values (changed on one side -> take it; both -> conflict).
 * - Recurses only when base, local, and remote are all plain objects.
 * - Ignores derived/volatile/metadata fields when deciding conflicts, while
 *   keeping the newest `updatedAt` and keeping `*Paise` twins aligned with the
 *   branch whose rupee field won.
 */

import { isIgnoredSyncField } from './derivedFields.ts';

const EXTRA_IGNORED_META_FIELDS = new Set<string>([
  '_revisions',
  '_revs_info',
  '_attachments',
  '_deleted',
]);

export interface ThreeWayMergeOptions {
  /** Additional field names to ignore when detecting conflicts. */
  ignoreFields?: Iterable<string>;
}

export interface ThreeWayMergeResult {
  merged: Record<string, unknown> | null;
  conflictingFields: string[];
  mergedFields: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOwnDefined(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) {
    return true;
  }
  if (a === null || b === null || a === undefined || b === undefined) {
    return false;
  }
  if (typeof a !== typeof b || typeof a !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!valuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!hasOwnDefined(b, k)) return false;
      if (!valuesEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

function pickNewestTimestamp(a: unknown, b: unknown, fallback: unknown): unknown {
  const candidates = [a, b].filter(
    (v): v is string => typeof v === 'string' && v.trim().length > 0
  );
  if (candidates.length === 0) return fallback;
  if (candidates.length === 1) return candidates[0];
  const tA = Date.parse(candidates[0]);
  const tB = Date.parse(candidates[1]);
  if (!Number.isNaN(tA) && !Number.isNaN(tB)) {
    return tB > tA ? candidates[1] : candidates[0];
  }
  return candidates[1] > candidates[0] ? candidates[1] : candidates[0];
}

function mergeObjects(
  base: Record<string, unknown>,
  local: Record<string, unknown>,
  remote: Record<string, unknown>,
  extraIgnored: Set<string>,
  prefix: string,
  applyDerivedRules: boolean
): {
  merged: Record<string, unknown>;
  conflictingFields: string[];
  mergedFields: string[];
  remoteTakenKeys: Set<string>;
} {
  const allKeys = new Set<string>([
    ...Object.keys(base),
    ...Object.keys(local),
    ...Object.keys(remote),
  ]);

  const merged: Record<string, unknown> = {};
  const conflictingFields: string[] = [];
  const mergedFields: string[] = [];
  const remoteTakenKeys = new Set<string>();
  const deferredDerivedKeys: string[] = [];

  for (const key of Array.from(allKeys).sort()) {
    if (EXTRA_IGNORED_META_FIELDS.has(key)) continue;
    if (key === '_id' || key === '_rev' || key === '_conflicts') continue;

    if (applyDerivedRules && (isIgnoredSyncField(key) || extraIgnored.has(key))) {
      deferredDerivedKeys.push(key);
      continue;
    }

    const path = prefix ? `${prefix}.${key}` : key;
    const hasBase = hasOwnDefined(base, key);
    const hasLocal = hasOwnDefined(local, key);
    const hasRemote = hasOwnDefined(remote, key);

    const valBase = base[key];
    const valLocal = local[key];
    const valRemote = remote[key];

    const changedL = hasLocal !== hasBase || (hasLocal && !valuesEqual(valLocal, valBase));
    const changedR = hasRemote !== hasBase || (hasRemote && !valuesEqual(valRemote, valBase));

    if (!changedL && !changedR) {
      if (hasBase) {
        merged[key] = valBase;
      }
      continue;
    }

    if (changedL && !changedR) {
      if (hasLocal) {
        merged[key] = valLocal;
      }
      mergedFields.push(path);
      continue;
    }

    if (!changedL && changedR) {
      if (hasRemote) {
        merged[key] = valRemote;
      }
      remoteTakenKeys.add(key);
      mergedFields.push(path);
      continue;
    }

    // Both sides changed
    if (hasLocal === hasRemote && (!hasLocal || valuesEqual(valLocal, valRemote))) {
      if (hasLocal) {
        merged[key] = valLocal;
      }
      mergedFields.push(path);
      continue;
    }

    // Recursively merge plain objects only when base, local, and remote are all plain objects
    if (
      hasBase &&
      hasLocal &&
      hasRemote &&
      isPlainObject(valBase) &&
      isPlainObject(valLocal) &&
      isPlainObject(valRemote)
    ) {
      const nested = mergeObjects(valBase, valLocal, valRemote, extraIgnored, path, false);
      if (nested.conflictingFields.length === 0) {
        merged[key] = nested.merged;
        mergedFields.push(...nested.mergedFields);
      } else {
        conflictingFields.push(...nested.conflictingFields);
      }
      continue;
    }

    // Arrays, primitives, type changes, or add/delete vs edit conflict
    conflictingFields.push(path);
  }

  // Re-attach derived / volatile fields safely after business keys are chosen
  if (applyDerivedRules) {
    for (const key of deferredDerivedKeys) {
      if (key === 'updatedAt') {
        const newest = pickNewestTimestamp(local.updatedAt, remote.updatedAt, base.updatedAt);
        if (newest !== undefined) {
          merged.updatedAt = newest;
        }
        continue;
      }

      if (key.endsWith('Paise')) {
        const companionKey = key.slice(0, -'Paise'.length);
        if (remoteTakenKeys.has(companionKey) && hasOwnDefined(remote, key)) {
          merged[key] = remote[key];
          continue;
        }
      }

      if (hasOwnDefined(local, key)) {
        merged[key] = local[key];
      } else if (hasOwnDefined(remote, key)) {
        merged[key] = remote[key];
      } else if (hasOwnDefined(base, key)) {
        merged[key] = base[key];
      }
    }
  }

  return { merged, conflictingFields, mergedFields, remoteTakenKeys };
}

/**
 * Pure three-way merge against a common ancestor `base`.
 * Returns `{ merged: null, conflictingFields }` if any non-derived field conflicts
 * or if any input document is missing or deleted.
 */
export function threeWayMerge(
  base: Record<string, unknown> | null | undefined,
  local: Record<string, unknown> | null | undefined,
  remote: Record<string, unknown> | null | undefined,
  opts?: ThreeWayMergeOptions
): ThreeWayMergeResult {
  if (!base || !local || !remote) {
    return { merged: null, conflictingFields: [], mergedFields: [] };
  }

  if (base._deleted === true || local._deleted === true || remote._deleted === true) {
    return { merged: null, conflictingFields: ['_deleted'], mergedFields: [] };
  }

  const extraIgnored = new Set<string>(opts?.ignoreFields ? Array.from(opts.ignoreFields) : []);
  const result = mergeObjects(base, local, remote, extraIgnored, '', true);

  if (result.conflictingFields.length > 0) {
    return {
      merged: null,
      conflictingFields: result.conflictingFields.sort(),
      mergedFields: [],
    };
  }

  return {
    merged: result.merged,
    conflictingFields: [],
    mergedFields: result.mergedFields.sort(),
  };
}
