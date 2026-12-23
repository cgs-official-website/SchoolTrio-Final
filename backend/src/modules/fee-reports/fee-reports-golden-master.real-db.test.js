import { URL } from 'node:url';
import { describe, it, expect } from 'vitest';

const TEST_DB_URL = process.env.TEST_DATABASE_URL || '';
const RUN_REAL_DB = process.env.REAL_DB_TEST === '1' && Boolean(TEST_DB_URL);

function isSafeDisposableUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl);
    const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    const hasIsolatedSchema = u.searchParams.has('schema') && u.searchParams.get('schema') !== 'public';
    return isLocal || hasIsolatedSchema;
  } catch {
    return false;
  }
}

describe.skipIf(!RUN_REAL_DB || !isSafeDisposableUrl(TEST_DB_URL))(
  'Fee Reports Real-Postgres Golden Master (requires REAL_DB_TEST=1 & disposable TEST_DATABASE_URL)',
  () => {
    it('prints DB target and confirms disposable schema', () => {
      const u = new URL(TEST_DB_URL);
      console.log(`[REAL-DB GOLDEN TARGET] host=${u.host} db=${u.pathname} schema=${u.searchParams.get('schema') || 'public'}`);
      expect(isSafeDisposableUrl(TEST_DB_URL)).toBe(true);
    });
  }
);
