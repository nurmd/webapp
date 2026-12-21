// @vitest-environment node
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function computeApkVersionCodeViaAwk(version: string): number {
  const out = execFileSync(
    'awk',
    ['-F.', '{printf "%d%02d%03d", $1, $2, $3}'],
    { input: `${version}\n`, encoding: 'utf8' }
  );
  return Number(out.trim());
}

describe('Android versionCode monotonicity (%d%02d%03d)', () => {
  it('uses %d%02d%03d in both build-apk.sh and verify-release.sh', () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const buildApk = fs.readFileSync(path.join(repoRoot, 'scripts/build-apk.sh'), 'utf8');
    const verifyRelease = fs.readFileSync(path.join(repoRoot, 'scripts/verify-release.sh'), 'utf8');

    expect(buildApk).toContain('%d%02d%03d');
    expect(buildApk).not.toContain('%d%02d%02d');
    expect(verifyRelease).toContain('%d%02d%03d');
    expect(verifyRelease).not.toContain('%d%02d%02d');
  });

  it('produces monotonic versionCodes across 1.2.x and 1.3.x', () => {
    const v1250 = computeApkVersionCodeViaAwk('1.2.50');
    const v12111 = computeApkVersionCodeViaAwk('1.2.111');
    const v130 = computeApkVersionCodeViaAwk('1.3.0');
    const v131 = computeApkVersionCodeViaAwk('1.3.1');

    expect(v1250).toBe(102050);
    expect(v12111).toBe(102111);
    expect(v130).toBe(103000);
    expect(v131).toBe(103001);

    expect(v1250).toBeLessThan(v12111);
    expect(v130).toBeGreaterThan(v12111);
    expect(v131).toBeGreaterThan(v130);
  });
});
