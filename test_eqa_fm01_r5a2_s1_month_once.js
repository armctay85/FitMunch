'use strict';
/**
 * EQA lock S1, FM-01 r5a-2. ISSUED Sat 5 Dec 2026 AEDT by Elite QA. Commit unchanged at the repo root; never edit or delete.
 * The UTC month is computed once per checkAndConsume call and passed through to the advisory lock key, the
 * all-feature total and the insert. No database: 'pg' is replaced by a recording fake, and every no-argument
 * `new Date()` returns a later month, so any second monthKey() in the call path shows up as a mismatch.
 * Paths covered: free under the cap (lock, SUM, INSERT) and paid (lock, INSERT).
 */
const MOCK_LOG = [];
jest.mock('pg', () => {
  class MockClient {
    query(sql, params) {
      MOCK_LOG.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params: params || [] });
      if (/SUM\(count\)/.test(sql)) return Promise.resolve({ rows: [{ total: 5 }] });
      return Promise.resolve({ rows: [] });
    }
    on() { return this; }
    off() { return this; }
    once() { return this; }
    removeListener() { return this; }
    release() {}
  }
  class MockPool {
    constructor(options) { this.options = options; }
    connect() { return Promise.resolve(new MockClient()); }
    query(sql, params) { return new MockClient().query(sql, params); }
    on() { return this; }
    end() { return Promise.resolve(); }
  }
  return { Pool: MockPool, Client: MockClient };
});

const SAVED = {};
const KEYS = ['DATABASE_URL', 'DATABASE_SSL', 'AI_FREE_MONTHLY_LIMIT', 'SMOKE_ACCOUNT_IDS'];
for (const k of KEYS) SAVED[k] = process.env[k];
process.env.DATABASE_URL = 'postgres://eqa-s1-fake@127.0.0.1:1/never_connects';
process.env.DATABASE_SSL = '0';
process.env.AI_FREE_MONTHLY_LIMIT = '10';
process.env.SMOKE_ACCOUNT_IDS = '';
const usage = require('./lib/ai-usage.js');

const RealDate = Date;
function withAdvancingMonths(fn) {
  let n = 0;
  const base = RealDate.UTC(2026, 11, 15, 12, 0, 0); // 15 Dec 2026 UTC
  class SteppingDate extends RealDate {
    constructor(...a) {
      if (a.length) { super(...a); return; }
      const d = new RealDate(base); d.setUTCMonth(d.getUTCMonth() + n); n += 1;
      super(d.getTime());
    }
    static now() { return RealDate.now(); }
  }
  global.Date = SteppingDate;
  return Promise.resolve().then(fn).finally(() => { global.Date = RealDate; });
}
const months = (rows) => rows.map((r) => {
  if (/pg_advisory_xact_lock/.test(r.sql)) return ['lock', String(r.params[0]).slice(String(r.params[0]).lastIndexOf(':') + 1)];
  if (/SUM\(count\)/.test(r.sql)) return ['sum', r.params[1]];
  if (/^INSERT INTO ai_usage_monthly/.test(r.sql)) return ['insert', r.params[1]];
  return null;
}).filter(Boolean);

describe('EQA FM-01 r5a-2 S1: one UTC month per call', () => {
  afterAll(async () => {
    try { await usage.endPoolForTests(); } catch (_) {}
    for (const k of KEYS) { if (SAVED[k] === undefined) delete process.env[k]; else process.env[k] = SAVED[k]; }
  });

  test('R5A2-S1a free: lock key, SUM and INSERT all use the same month', async () => {
    MOCK_LOG.length = 0;
    let res;
    await withAdvancingMonths(async () => { res = await usage.checkAndConsume({ userId: 'eqa-s1-free', tier: 'free', feature: 'chat' }); });
    const m = months(MOCK_LOG);
    expect(res).toEqual({ allowed: true, remaining: 4 });
    expect(m.map((x) => x[0])).toEqual(['lock', 'sum', 'insert']);
    expect(new Set(m.map((x) => x[1])).size).toBe(1);
  });

  test('R5A2-S1b paid: lock key and INSERT use the same month', async () => {
    MOCK_LOG.length = 0;
    let res;
    await withAdvancingMonths(async () => { res = await usage.checkAndConsume({ userId: 'eqa-s1-paid', tier: 'pro', feature: 'insight' }); });
    const m = months(MOCK_LOG);
    expect(res).toEqual({ allowed: true, remaining: null });
    expect(m.map((x) => x[0])).toEqual(['lock', 'insert']);
    expect(new Set(m.map((x) => x[1])).size).toBe(1);
  });
});
