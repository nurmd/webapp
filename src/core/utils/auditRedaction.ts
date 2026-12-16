import { redactSyncUrl } from './syncUrl.ts';

const SENSITIVE_AUDIT_KEY_RE = /password|token|secret|apiKey/i;

export function redactAuditSnapshot<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return (/^https?:\/\//i.test(value) ? redactSyncUrl(value) : value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactAuditSnapshot(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_AUDIT_KEY_RE.test(k)) continue;
      if (typeof v === 'string' && (/url/i.test(k) || /^https?:\/\//i.test(v))) {
        out[k] = /^https?:\/\//i.test(v) || /sync.*url|remote.*url/i.test(k) ? redactSyncUrl(v) : v;
      } else {
        out[k] = redactAuditSnapshot(v);
      }
    }
    return out as T;
  }
  return value;
}
