export const COLLECTION_FOLLOWUPS_STORAGE_KEY = 'gst_collection_followups';

export interface CollectionFollowup {
  partyId: string;
  snoozedUntil?: string;
  note?: string;
  updatedAt: string;
}

export type CollectionFollowupMap = Record<string, CollectionFollowup>;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function getFollowup(
  map: CollectionFollowupMap,
  partyId: string
): CollectionFollowup | undefined {
  return map[partyId];
}

export function isSnoozed(
  map: CollectionFollowupMap,
  partyId: string,
  now: Date = new Date()
): boolean {
  const entry = map[partyId];
  if (!entry?.snoozedUntil) return false;
  const untilMs = Date.parse(entry.snoozedUntil);
  if (Number.isNaN(untilMs)) return false;
  return untilMs > now.getTime();
}

export function snoozeParty(
  map: CollectionFollowupMap,
  partyId: string,
  days: number,
  now: Date = new Date()
): CollectionFollowupMap {
  const existing = map[partyId];
  const snoozedUntil = new Date(now.getTime() + days * MS_PER_DAY).toISOString();
  return {
    ...map,
    [partyId]: {
      ...existing,
      partyId,
      snoozedUntil,
      updatedAt: now.toISOString(),
    },
  };
}

export function clearSnooze(
  map: CollectionFollowupMap,
  partyId: string,
  now: Date = new Date()
): CollectionFollowupMap {
  const existing = map[partyId];
  if (!existing) return { ...map };
  const updated: CollectionFollowup = {
    ...existing,
    partyId,
    updatedAt: now.toISOString(),
  };
  delete updated.snoozedUntil;
  return {
    ...map,
    [partyId]: updated,
  };
}

export function setFollowupNote(
  map: CollectionFollowupMap,
  partyId: string,
  note: string,
  now: Date = new Date()
): CollectionFollowupMap {
  const existing = map[partyId];
  return {
    ...map,
    [partyId]: {
      ...existing,
      partyId,
      note: note.trim(),
      updatedAt: now.toISOString(),
    },
  };
}

export function loadCollectionFollowups(): CollectionFollowupMap {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(COLLECTION_FOLLOWUPS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as CollectionFollowupMap;
  } catch {
    return {};
  }
}

export function saveCollectionFollowups(map: CollectionFollowupMap): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(COLLECTION_FOLLOWUPS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or sandbox failures
  }
}
