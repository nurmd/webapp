/**
 * src/core/sync/conflictTriage.ts
 *
 * Pure, read-only conflict classifier for triage in the Data & Sync review UI.
 * Never mutates, resolves, or merges documents.
 */

import { isIgnoredSyncField } from './derivedFields.ts';
import { threeWayMerge } from './threeWayMerge.ts';

export type ConflictTriageClass =
  | 'ARBITRARY_ATTRIBUTION'
  | 'NEWER_SUPERSET'
  | 'ATTRIBUTION_OVERLAP'
  | 'BUSINESS_OVERLAP';

export interface ConflictTriageCounts {
  arbitraryAttribution: number;
  newerSuperset: number;
  attributionOverlap: number;
  businessOverlap: number;
}

export function computeTriageCounts(
  conflicts: ReadonlyArray<{ triageClass?: ConflictTriageClass }>
): ConflictTriageCounts {
  const counts: ConflictTriageCounts = {
    arbitraryAttribution: 0,
    newerSuperset: 0,
    attributionOverlap: 0,
    businessOverlap: 0,
  };
  for (const conflict of conflicts) {
    switch (conflict.triageClass) {
      case 'ARBITRARY_ATTRIBUTION':
        counts.arbitraryAttribution += 1;
        break;
      case 'NEWER_SUPERSET':
        counts.newerSuperset += 1;
        break;
      case 'ATTRIBUTION_OVERLAP':
        counts.attributionOverlap += 1;
        break;
      default:
        counts.businessOverlap += 1;
        break;
    }
  }
  return counts;
}

export const ACCOUNT_ATTRIBUTION_FIELDS = new Set<string>([
  'bankAccountId',
  'bankAccountName',
  'cashAccountId',
  'cashAccountName',
  'fromAccountId',
  'toAccountId',
  'accountId',
  'accountName',
]);

const EXTRA_IGNORED_META_FIELDS = new Set<string>([
  '_revisions',
  '_revs_info',
  '_attachments',
  '_deleted',
]);

export interface ConflictTriageResult {
  triageClass: ConflictTriageClass;
  conflictingFields: string[];
  supersetSide?: 'winning' | 'conflicting';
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

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string' && value.trim() === '') return true;
  return false;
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

function getValueAtPath(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (!isPlainObject(current)) return undefined;
    current = current[part];
  }
  return current;
}

function isAttributionFieldPath(fieldPath: string): boolean {
  if (ACCOUNT_ATTRIBUTION_FIELDS.has(fieldPath)) return true;
  const leaf = fieldPath.split('.').pop();
  return Boolean(leaf && ACCOUNT_ATTRIBUTION_FIELDS.has(leaf));
}

function shouldIgnoreComparisonKey(key: string, applyDerivedRules: boolean): boolean {
  if (EXTRA_IGNORED_META_FIELDS.has(key)) return true;
  if (applyDerivedRules && isIgnoredSyncField(key)) return true;
  return false;
}

function collectNonDerivedDiffFields(
  winning: Record<string, unknown>,
  losing: Record<string, unknown>,
  prefix = '',
  applyDerivedRules = true
): string[] {
  const diffs: string[] = [];
  const allKeys = new Set<string>([...Object.keys(winning), ...Object.keys(losing)]);

  for (const key of Array.from(allKeys).sort()) {
    if (shouldIgnoreComparisonKey(key, applyDerivedRules)) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    const hasW = hasOwnDefined(winning, key);
    const hasL = hasOwnDefined(losing, key);
    if (hasW === hasL && (!hasW || valuesEqual(winning[key], losing[key]))) {
      continue;
    }
    if (hasW && hasL && isPlainObject(winning[key]) && isPlainObject(losing[key])) {
      diffs.push(
        ...collectNonDerivedDiffFields(
          winning[key] as Record<string, unknown>,
          losing[key] as Record<string, unknown>,
          path,
          false
        )
      );
      continue;
    }
    diffs.push(path);
  }

  return diffs;
}

function checkUniqueSides(
  winning: Record<string, unknown>,
  losing: Record<string, unknown>,
  applyDerivedRules = true
): { winHasUnique: boolean; loseHasUnique: boolean } {
  let winHasUnique = false;
  let loseHasUnique = false;
  const allKeys = new Set<string>([...Object.keys(winning), ...Object.keys(losing)]);

  for (const key of allKeys) {
    if (shouldIgnoreComparisonKey(key, applyDerivedRules)) continue;
    const hasW = hasOwnDefined(winning, key);
    const hasL = hasOwnDefined(losing, key);
    const valW = winning[key];
    const valL = losing[key];

    if (hasW === hasL && (!hasW || valuesEqual(valW, valL))) {
      continue;
    }

    const emptyW = isEmptyValue(valW);
    const emptyL = isEmptyValue(valL);

    if (!emptyW && emptyL) {
      winHasUnique = true;
    } else if (emptyW && !emptyL) {
      loseHasUnique = true;
    } else if (isPlainObject(valW) && isPlainObject(valL)) {
      const nested = checkUniqueSides(valW, valL, false);
      winHasUnique = winHasUnique || nested.winHasUnique;
      loseHasUnique = loseHasUnique || nested.loseHasUnique;
    } else {
      winHasUnique = true;
      loseHasUnique = true;
    }

    if (winHasUnique && loseHasUnique) {
      break;
    }
  }

  return { winHasUnique, loseHasUnique };
}

function pickSupersetSide(
  winning: Record<string, unknown>,
  losing: Record<string, unknown>
): 'winning' | 'conflicting' {
  const tW = typeof winning.updatedAt === 'string' ? Date.parse(winning.updatedAt) : Number.NaN;
  const tL = typeof losing.updatedAt === 'string' ? Date.parse(losing.updatedAt) : Number.NaN;
  if (!Number.isNaN(tW) && !Number.isNaN(tL) && tL > tW) {
    return 'conflicting';
  }
  return 'winning';
}

function filterConflictingFields(fields: string[]): string[] {
  return Array.from(
    new Set(
      fields.filter(
        (field) =>
          !isIgnoredSyncField(field) &&
          !EXTRA_IGNORED_META_FIELDS.has(field)
      )
    )
  ).sort();
}

/**
 * Classifies a conflict read-only with precedence:
 *   ARBITRARY_ATTRIBUTION > NEWER_SUPERSET > ATTRIBUTION_OVERLAP > BUSINESS_OVERLAP
 *
 * - `ARBITRARY_ATTRIBUTION`: verified ancestor exists and every conflicting
 *   field is an account-attribution field that was empty/undefined in ancestor.
 * - `NEWER_SUPERSET`: one branch has no unique non-derived data relative to the
 *   other (including derived-only differences).
 * - `ATTRIBUTION_OVERLAP`: every conflicting field is in
 *   `ACCOUNT_ATTRIBUTION_FIELDS` (e.g. ancestor already held a bank, or ancestor
 *   is missing).
 * - `BUSINESS_OVERLAP`: at least one conflicting field is not an attribution
 *   field (or payload is unavailable).
 */
export function classifyConflict(
  ancestor: Record<string, unknown> | null | undefined,
  winning: Record<string, unknown> | null | undefined,
  losing: Record<string, unknown> | null | undefined,
  precomputedConflictingFields?: string[]
): ConflictTriageResult {
  if (!winning || !losing) {
    return {
      triageClass: 'BUSINESS_OVERLAP',
      conflictingFields: precomputedConflictingFields
        ? filterConflictingFields(precomputedConflictingFields)
        : [],
    };
  }

  let conflictingFields: string[];
  if (precomputedConflictingFields) {
    conflictingFields = filterConflictingFields(precomputedConflictingFields);
  } else if (ancestor) {
    const mergeResult = threeWayMerge(ancestor, winning, losing);
    conflictingFields = filterConflictingFields(mergeResult.conflictingFields);
  } else {
    conflictingFields = filterConflictingFields(collectNonDerivedDiffFields(winning, losing));
  }

  // 1. ARBITRARY_ATTRIBUTION: requires verified ancestor where every conflicting
  //    field is an account-attribution field and was empty/undefined.
  if (
    ancestor &&
    conflictingFields.length > 0 &&
    conflictingFields.every(
      (field) => isAttributionFieldPath(field) && isEmptyValue(getValueAtPath(ancestor, field))
    )
  ) {
    return {
      triageClass: 'ARBITRARY_ATTRIBUTION',
      conflictingFields,
    };
  }

  // 2. NEWER_SUPERSET: one branch contains no unique non-derived data relative
  //    to the other (including derived-only differences).
  const { winHasUnique, loseHasUnique } = checkUniqueSides(winning, losing);
  if (winHasUnique && !loseHasUnique) {
    return {
      triageClass: 'NEWER_SUPERSET',
      conflictingFields,
      supersetSide: 'winning',
    };
  }
  if (loseHasUnique && !winHasUnique) {
    return {
      triageClass: 'NEWER_SUPERSET',
      conflictingFields,
      supersetSide: 'conflicting',
    };
  }
  if (!winHasUnique && !loseHasUnique) {
    return {
      triageClass: 'NEWER_SUPERSET',
      conflictingFields: [],
      supersetSide: pickSupersetSide(winning, losing),
    };
  }

  // 3. ATTRIBUTION_OVERLAP: every conflicting field is an account-attribution field.
  if (
    conflictingFields.length > 0 &&
    conflictingFields.every((field) => isAttributionFieldPath(field))
  ) {
    return {
      triageClass: 'ATTRIBUTION_OVERLAP',
      conflictingFields,
    };
  }

  // 4. BUSINESS_OVERLAP: at least one conflicting field is not an attribution field.
  return {
    triageClass: 'BUSINESS_OVERLAP',
    conflictingFields,
  };
}
