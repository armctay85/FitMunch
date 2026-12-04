'use strict';
/**
 * EQA lock, FM-01 r5a (shared AI allowance, atomic cap). Real Postgres rows.
 * Locked by Elite QA, Sat 5 Dec 2026 AEDT. Commit this file unchanged at the repo root. Do not edit or delete.
 * Rows: V1-14, E-05, E-06, E-08, E-12, E-24, N2 (behaviour), N3, A1 (pool contention on the library's own pool,
 * prod settings 3s connect / 2s statement), A2/A3 (7-caller parity), "no transaction across a provider call".
 *
 * Needs TEST_DATABASE_URL (CI's postgres service). Skipped locally without it; fails in CI if missing.
 * Writes only rows whose user_id starts with 'eqa-r5a-' in ai_usage_monthly, plus one temporary trigger it drops.
 * Never point it at a real database.
 * Tolerates FWC-3: sets DATABASE_SSL=0 before anything loads, and never reads the getPool() Pool block text.
 */
process.env.DATABASE_SSL = '0';
const URL = process.env.TEST_DATABASE_URL;
if (!URL && process.env.CI) throw new Error('test_eqa_fm01_r5a_pg: TEST_DATABASE_URL is required in CI');
if (URL && /neon|supabase|amazonaws|vercel|railway|rlwy|fitmunch\.com/i.test(URL)) throw new Error('TEST_DATABASE_URL looks like a real database');
const maybe = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;

const { Pool } = require('pg');
const usage = require('./lib/ai-usage.js');

const RUN = 'eqa-r5a-' + process.pid + '-' + Date.now().toString(36);
const uid = (tag) => RUN + '-' + tag;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DEAD_URL = 'postgres://eqa:eqa@127.0.0.1:1/eqa_dead';
const T = 30000;

let admin;
const M = () => usage.monthKey();
async function seed(userId, rows) {
  await admin.query('DELETE FROM ai_usage_monthly WHERE user_id = $1', [userId]);
  for (const [feature, count] of Object.entries(rows)) {
    if (count > 0) await admin.query('INSERT INTO ai_usage_monthly (user_id, month, feature, count) VALUES ($1,$2,$3,$4)', [userId, M(), feature, count]);
  }
}
async function total(userId, month = M()) {
  return (await admin.query('SELECT COALESCE(SUM(count),0)::int AS n FROM ai_usage_monthly WHERE user_id=$1 AND month=$2', [userId, month])).rows[0].n;
}
async function featureCount(userId, feature, month = M()) {
  const r = await admin.query('SELECT count FROM ai_usage_monthly WHERE user_id=$1 AND month=$2 AND feature=$3', [userId, month, feature]);
  return r.rows.length ? Number(r.rows[0].count) : 0;
}
async function burst(n, ctxOf) {
  const t0 = Date.now();
  const settled = await Promise.allSettled(Array.from({ length: n }, (_, i) => usage.checkAndConsume(ctxOf(i))));
  const ok = settled.filter((s) => s.status === 'fulfilled').map((s) => s.value);
  return {
    ms: Date.now() - t0,
    allowed: ok.filter((v) => v && v.allowed === true).length,
    unavailable: ok.filter((v) => v && v.unavailable).length,
    rejected: settled.filter((s) => s.status === 'rejected').length,
    values: ok,
  };
}
const lockKeySpec = (userId) => String(userId) + ':' + M(); // design v2: allowanceLockKey = userId + ':' + UTC monthKey

const FEATURES5 = ['chat', 'insight', 'workout_plan', 'weekly_review', 'receipt_scan'];
// The 7 production callers on main 57e992d (static parity is R5A-S10).
const CALLERS = [
  { name: 'api_server insight', feature: 'insight', id: (t) => uid('c1-' + t), tier: 'free' },
  { name: 'api_server chat', feature: 'chat', id: (t) => uid('c2-' + t), tier: 'free' },
  { name: 'api_server workout_plan', feature: 'workout_plan', id: (t) => uid('c3-' + t), tier: 'free' },
  { name: 'api_server weekly_review', feature: 'weekly_review', id: (t) => uid('c4-' + t), tier: 'free' },
  { name: 'meal-planner meal_plan', feature: 'meal_plan', id: (t) => uid('c5-' + t), tier: 'free' },
  { name: 'receipt-scanner user receipt_scan', feature: 'receipt_scan', id: (t) => uid('c6-' + t), tier: 'free' },
  { name: 'receipt-scanner guest receipt_scan', feature: 'receipt_scan', id: (t) => 'guest:' + uid('c7-' + t), tier: 'free' },
];

maybe('EQA FM-01 r5a real Postgres locks', () => {
  beforeAll(async () => {
    process.env.AI_FREE_MONTHLY_LIMIT = '10';
    process.env.SMOKE_ACCOUNT_IDS = uid('smoke');
    process.env.SMOKE_DAILY_AI_CAP = '3';
    admin = new Pool({ connectionString: URL, max: 4 });
    await admin.query(`CREATE TABLE IF NOT EXISTS ai_usage_monthly (
      user_id TEXT NOT NULL, month TEXT NOT NULL, feature TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (user_id, month, feature))`);
    await admin.query("DELETE FROM ai_usage_monthly WHERE user_id LIKE 'eqa-r5a-%' OR user_id LIKE 'guest:eqa-r5a-%'");
  }, T);
  beforeEach(() => {
    process.env.AI_FREE_MONTHLY_LIMIT = '10';
    process.env.SMOKE_ACCOUNT_IDS = uid('smoke');
    process.env.SMOKE_DAILY_AI_CAP = '3';
  });
  afterAll(async () => {
    try { await admin.query('DROP TRIGGER IF EXISTS eqa_r5a_wfail ON ai_usage_monthly'); } catch (_) {}
    try { await admin.query('DROP FUNCTION IF EXISTS eqa_r5a_wfail_fn()'); } catch (_) {}
    try { await admin.query("DELETE FROM ai_usage_monthly WHERE user_id LIKE 'eqa-r5a-%' OR user_id LIKE 'guest:eqa-r5a-%'"); } catch (_) {}
    try { await admin.end(); } catch (_) {}
    try { await usage.endPoolForTests(); } catch (_) {}
  }, T);

  // ---------- V1-14 / E-08 ----------
  test('R5A-P01 V1-14: 20 concurrent meal_plan calls at 9 of 10 allow exactly 1, ledger 10', async () => {
    const u = uid('p01'); await seed(u, { chat: 9 });
    const b = await burst(20, () => ({ userId: u, tier: 'free', feature: 'meal_plan' }));
    expect({ allowed: b.allowed, unavailable: b.unavailable, rejected: b.rejected, ledger: await total(u) })
      .toEqual({ allowed: 1, unavailable: 0, rejected: 0, ledger: 10 });
  }, T);

  test('R5A-P02 E-08: 20 concurrent chat calls at 9 of 10 allow exactly 1; the 19 others are the cap shape', async () => {
    const u = uid('p02'); await seed(u, { insight: 9 });
    const b = await burst(20, () => ({ userId: u, tier: 'free', feature: 'chat' }));
    const denied = b.values.filter((v) => !v.allowed);
    expect({ allowed: b.allowed, ledger: await total(u), denied: denied.length }).toEqual({ allowed: 1, ledger: 10, denied: 19 });
    expect(denied.every((v) => v.upgrade === true && v.limit === 10 && v.used === 10 && !v.unavailable)).toBe(true);
    expect(b.values.filter((v) => v.allowed).map((v) => v.remaining)).toEqual([0]);
  }, T);

  test('R5A-P03 E-08 guard: 20 concurrent at 10 of 10 allow none, ledger stays 10', async () => {
    const u = uid('p03'); await seed(u, { chat: 6, insight: 4 });
    const b = await burst(20, (i) => ({ userId: u, tier: 'free', feature: FEATURES5[i % 5] }));
    expect({ allowed: b.allowed, unavailable: b.unavailable, rejected: b.rejected, ledger: await total(u) })
      .toEqual({ allowed: 0, unavailable: 0, rejected: 0, ledger: 10 });
  }, T);

  test('R5A-P04 E-08: 20 concurrent from 0 of 10 allow exactly 10, remaining 9..0 each once, ledger 10', async () => {
    const u = uid('p04'); await seed(u, {});
    const b = await burst(20, () => ({ userId: u, tier: 'free', feature: 'chat' }));
    const rem = b.values.filter((v) => v.allowed).map((v) => v.remaining).sort((a, c) => a - c);
    expect({ allowed: b.allowed, ledger: await total(u), rem }).toEqual({ allowed: 10, ledger: 10, rem: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] });
  }, T);

  test('R5A-P05 E-08 guard: limit 0 allows none of 20 concurrent and writes nothing', async () => {
    process.env.AI_FREE_MONTHLY_LIMIT = '0';
    const u = uid('p05'); await seed(u, { chat: 2 });
    const b = await burst(20, () => ({ userId: u, tier: 'free', feature: 'chat' }));
    expect({ allowed: b.allowed, ledger: await total(u) }).toEqual({ allowed: 0, ledger: 2 });
    expect(b.values.every((v) => v.limit === 0 && v.upgrade === true && v.used === 2)).toBe(true);
  }, T);

  test('R5A-P06 E-08/E-12 guard: smoke daily cap 3 is exact under 20 concurrent; no monthly row is written', async () => {
    const u = uid('smoke');
    await admin.query('DELETE FROM ai_usage_monthly WHERE user_id = $1', [u]);
    const b = await burst(20, () => ({ userId: u, tier: 'free', feature: 'chat' }));
    const day = usage.dayKey();
    expect({ allowed: b.allowed, daily: await featureCount(u, 'smoke_calls', day), monthly: await total(u) })
      .toEqual({ allowed: 3, daily: 3, monthly: 0 });
    expect(b.values.filter((v) => v.allowed).every((v) => v.smoke === true && v.userId === u && v.day === day)).toBe(true);
    expect(b.values.filter((v) => !v.allowed).every((v) => v.smoke === true && v.limit === 3 && v.used === 3 && v.upgrade === false)).toBe(true);
    await admin.query('DELETE FROM ai_usage_monthly WHERE user_id = $1', [u]);
  }, T);

  test('R5A-P07 E-08 guard: paid is unaffected; 20 concurrent at 40 used all allowed, remaining null, +20', async () => {
    const u = uid('p07'); await seed(u, { chat: 40 });
    const b = await burst(20, () => ({ userId: u, tier: 'pro', feature: 'chat' }));
    expect({ allowed: b.allowed, ledger: await total(u) }).toEqual({ allowed: 20, ledger: 60 });
    expect(b.values.every((v) => v.allowed === true && v.remaining === null && Object.keys(v).length === 2)).toBe(true);
  }, T);

  // ---------- E-05 ----------
  test('R5A-P08 E-05: 20 concurrent across chat, insight, workout_plan, weekly_review, receipt_scan at 9 of 10 allow exactly 1', async () => {
    const u = uid('p08'); await seed(u, { chat: 3, insight: 2, workout_plan: 2, weekly_review: 1, receipt_scan: 1 });
    const b = await burst(20, (i) => ({ userId: u, tier: 'free', feature: FEATURES5[i % 5] }));
    expect({ allowed: b.allowed, unavailable: b.unavailable, ledger: await total(u) }).toEqual({ allowed: 1, unavailable: 0, ledger: 10 });
  }, T);

  test('R5A-P09 E-05 guard: each of the five features at 9 is allowed once with remaining 0, then refused at 10', async () => {
    const got = [];
    for (const f of FEATURES5) {
      const u = uid('p09-' + f); await seed(u, { meal_plan: 9 });
      const a = await usage.checkAndConsume({ userId: u, tier: 'free', feature: f });
      const b = await usage.checkAndConsume({ userId: u, tier: 'free', feature: f });
      got.push([f, a, b, await featureCount(u, f)]);
    }
    expect(got).toEqual(FEATURES5.map((f) => [f, { allowed: true, remaining: 0 }, { allowed: false, limit: 10, used: 10, upgrade: true }, 1]));
  }, T);

  // ---------- A1 pool contention on prod pool settings ----------
  test('R5A-P10 A1: the library pool keeps prod settings (3s connect, 2s statement, default max 10)', async () => {
    // Reach the pool the library built, without reading the constructor text (FWC-3 edits that block).
    const holder = {};
    const { Pool: P } = require('pg');
    const opts = await new Promise((resolve) => {
      const orig = P.prototype.connect;
      P.prototype.connect = function (...a) { holder.opts = this.options; P.prototype.connect = orig; return orig.apply(this, a); };
      usage.checkAndConsume({ userId: uid('p10b'), tier: 'free', feature: 'chat' }).then(() => resolve(holder.opts || null), () => resolve(holder.opts || null));
      setTimeout(() => resolve(holder.opts || null), 5000);
    });
    // Guard: these are the prod values main sets; r5a must not change them (brief: do not edit getPool()).
    expect(opts === null ? null : { c: opts.connectionTimeoutMillis, s: opts.statement_timeout, max: opts.max })
      .toEqual({ c: 3000, s: 2000, max: 10 });
  }, T);

  test('R5A-P11 A1: 40 concurrent mixed-feature calls at 9 of 10 through the library pool (4x max): 1 allowed, 0 unavailable, 0 thrown, under 8 s', async () => {
    const u = uid('p11'); await seed(u, { chat: 5, insight: 4 });
    const b = await burst(40, (i) => ({ userId: u, tier: 'free', feature: FEATURES5[i % 5] }));
    expect({ allowed: b.allowed, unavailable: b.unavailable, rejected: b.rejected, ledger: await total(u), fast: b.ms < 8000 })
      .toEqual({ allowed: 1, unavailable: 0, rejected: 0, ledger: 10, fast: true });
  }, T);

  test('R5A-P12 A1 + N2: while another session holds the allowanceLockKey lock for 1.2 s, 15 calls wait, then exactly 1 is allowed, 0 unavailable', async () => {
    const u = uid('p12'); await seed(u, { chat: 9 });
    const c = await admin.connect();
    let releasedAt = 0;
    try {
      await c.query('BEGIN');
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockKeySpec(u)]);
      const settleTimes = [];
      const p = Promise.allSettled(Array.from({ length: 15 }, () => usage.checkAndConsume({ userId: u, tier: 'free', feature: 'chat' })
        .then((v) => { settleTimes.push(Date.now()); return v; })));
      await sleep(1200);
      releasedAt = Date.now();
      await c.query('COMMIT');
      const s = await p;
      const vals = s.filter((x) => x.status === 'fulfilled').map((x) => x.value);
      expect({
        settledBeforeRelease: settleTimes.filter((t) => t < releasedAt).length,
        allowed: vals.filter((v) => v.allowed).length,
        unavailable: vals.filter((v) => v.unavailable).length,
        rejected: s.filter((x) => x.status === 'rejected').length,
        ledger: await total(u),
      }).toEqual({ settledBeforeRelease: 0, allowed: 1, unavailable: 0, rejected: 0, ledger: 10 });
    } finally {
      try { await c.query('ROLLBACK'); } catch (_) {}
      c.release();
    }
  }, T);

  test('R5A-P13 N2 guard: a lock on another user\'s key does not block this user', async () => {
    const u = uid('p13'); const other = uid('p13-other'); await seed(u, { chat: 1 });
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockKeySpec(other)]);
      const t0 = Date.now();
      const v = await usage.checkAndConsume({ userId: u, tier: 'free', feature: 'chat' });
      expect({ v, fast: Date.now() - t0 < 1000 }).toEqual({ v: { allowed: true, remaining: 8 }, fast: true });
    } finally { try { await c.query('ROLLBACK'); } catch (_) {} c.release(); }
  }, T);

  // ---------- A2 per-caller race, A3 per-caller shapes ----------
  for (const k of CALLERS) {
    test(`R5A-P14 A2 [${k.name}]: 20 concurrent at 9 of 10 allow exactly 1`, async () => {
      const u = k.id('race'); const base = k.feature === 'insight' ? 'chat' : 'insight'; await seed(u, { [base]: 4, [k.feature]: 5 });
      const b = await burst(20, () => ({ userId: u, tier: k.tier, feature: k.feature }));
      expect({ allowed: b.allowed, unavailable: b.unavailable, rejected: b.rejected, ledger: await total(u) })
        .toEqual({ allowed: 1, unavailable: 0, rejected: 0, ledger: 10 });
    }, T);
  }

  test('R5A-P15 A3 guard: every caller gets main\'s exact return shapes on real Postgres (under cap, last call, at cap, limit 0, paid)', async () => {
    const got = []; const want = [];
    for (const k of CALLERS) {
      const u = k.id('shape'); await seed(u, { chat: 7 });
      const a = await usage.checkAndConsume({ userId: u, tier: k.tier, feature: k.feature });
      const b = await usage.checkAndConsume({ userId: u, tier: k.tier, feature: k.feature });
      const c = await usage.checkAndConsume({ userId: u, tier: k.tier, feature: k.feature });
      const d = await usage.checkAndConsume({ userId: u, tier: k.tier, feature: k.feature });
      process.env.AI_FREE_MONTHLY_LIMIT = '0';
      const e = await usage.checkAndConsume({ userId: u, tier: k.tier, feature: k.feature });
      process.env.AI_FREE_MONTHLY_LIMIT = '10';
      const p = await usage.checkAndConsume({ userId: u, tier: 'pro', feature: k.feature });
      got.push([k.name, a, b, c, d, e, p, await total(u)]);
      want.push([k.name, { allowed: true, remaining: 2 }, { allowed: true, remaining: 1 }, { allowed: true, remaining: 0 },
        { allowed: false, limit: 10, used: 10, upgrade: true }, { allowed: false, limit: 0, used: 10, upgrade: true }, { allowed: true, remaining: null }, 11]);
    }
    expect(got).toEqual(want);
  }, T);

  // ---------- write failure (real Postgres, trigger) ----------
  test('R5A-P16 A3/E-24 guard: a ledger write that fails in Postgres gives free the unavailable shape (ledger unchanged) and paid stays allowed', async () => {
    const u = uid('wfail-free'); const pu = uid('wfail-paid');
    await seed(u, { chat: 4 }); await seed(pu, {});
    await admin.query(`CREATE OR REPLACE FUNCTION eqa_r5a_wfail_fn() RETURNS trigger AS $$
      BEGIN IF NEW.user_id LIKE 'eqa-r5a-%-wfail%' THEN RAISE EXCEPTION 'eqa forced write failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await admin.query('DROP TRIGGER IF EXISTS eqa_r5a_wfail ON ai_usage_monthly');
    await admin.query('CREATE TRIGGER eqa_r5a_wfail BEFORE INSERT OR UPDATE ON ai_usage_monthly FOR EACH ROW EXECUTE FUNCTION eqa_r5a_wfail_fn()');
    try {
      const f = await usage.checkAndConsume({ userId: u, tier: 'free', feature: 'chat' });
      const p = await usage.checkAndConsume({ userId: pu, tier: 'pro', feature: 'chat' });
      expect({ f, p, ledger: await total(u), paidLedger: await total(pu) }).toEqual({
        f: { allowed: false, unavailable: true, limit: 10, used: 4, upgrade: false },
        p: { allowed: true, remaining: null }, ledger: 4, paidLedger: 0,
      });
    } finally {
      await admin.query('DROP TRIGGER IF EXISTS eqa_r5a_wfail ON ai_usage_monthly');
      await admin.query('DROP FUNCTION IF EXISTS eqa_r5a_wfail_fn()');
    }
  }, T);

  // ---------- no transaction across a provider call ----------
  test('R5A-P17 no tx across a provider call: when checkAndConsume resolves, its lock is free and no session is idle in transaction', async () => {
    const u = uid('p17'); await seed(u, { chat: 2 });
    const v = await usage.checkAndConsume({ userId: u, tier: 'free', feature: 'chat' });
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      const free = (await c.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS ok', [lockKeySpec(u)])).rows[0].ok;
      await c.query('ROLLBACK');
      const idle = (await admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%' AND pid <> pg_backend_pid()")).rows[0].n;
      expect({ v, free, idle }).toEqual({ v: { allowed: true, remaining: 7 }, free: true, idle: 0 });
    } finally { c.release(); }
  }, T);

  test('R5A-P18 withAllowanceTx: commits fn\'s write and returns its value; rolls back and rethrows on throw; holds the same lock checkAndConsume takes', async () => {
    expect(typeof usage.withAllowanceTx).toBe('function');
    const u = uid('p18'); await seed(u, { chat: 9 });
    const r = await usage.withAllowanceTx(u, async (c) => {
      await c.query('UPDATE ai_usage_monthly SET count = count - 1 WHERE user_id=$1 AND month=$2 AND feature=$3', [u, M(), 'chat']);
      return 'done';
    });
    expect([r, await total(u)]).toEqual(['done', 8]);
    let msg = null;
    try {
      await usage.withAllowanceTx(u, async (c) => {
        await c.query('UPDATE ai_usage_monthly SET count = 0 WHERE user_id=$1', [u]);
        throw new Error('eqa boom');
      });
    } catch (e) { msg = e.message; }
    expect([msg, await total(u)]).toEqual(['eqa boom', 8]);
    // Same key: checkAndConsume waits while withAllowanceTx holds the lock.
    let held = 0;
    const tx = usage.withAllowanceTx(u, async () => { await sleep(600); held = Date.now(); });
    await sleep(50);
    const v = await usage.checkAndConsume({ userId: u, tier: 'free', feature: 'chat' });
    const after = Date.now();
    await tx;
    expect({ v, waited: held > 0 && after >= held }).toEqual({ v: { allowed: true, remaining: 1 }, waited: true });
  }, T);

  // ---------- N3 snapshot, real Postgres ----------
  test('R5A-P19 N3: allowanceSnapshot on real Postgres: free all-feature SUM, paid none, smoke daily count, limit 0; read-only', async () => {
    expect(typeof usage.allowanceSnapshot).toBe('function');
    const u = uid('p19'); await seed(u, { chat: 4, insight: 3, receipt_scan: 2 });
    const free = await usage.allowanceSnapshot(u, 'free');
    const paid = await usage.allowanceSnapshot(u, 'pro');
    process.env.AI_FREE_MONTHLY_LIMIT = '0';
    const zero = await usage.allowanceSnapshot(u, 'free');
    process.env.AI_FREE_MONTHLY_LIMIT = '10';
    const s = uid('smoke');
    await admin.query('DELETE FROM ai_usage_monthly WHERE user_id = $1', [s]);
    await admin.query('INSERT INTO ai_usage_monthly (user_id, month, feature, count) VALUES ($1,$2,$3,2)', [s, usage.dayKey(), 'smoke_calls']);
    const smoke = await usage.allowanceSnapshot(s, 'free');
    expect({
      free: [free.used, free.limit, free.remaining, !!free.unavailable],
      paid: [paid.remaining, !!paid.unavailable],
      zero: [zero.limit, zero.remaining],
      smoke: [smoke.used, smoke.limit, smoke.remaining, smoke.smoke],
      ledger: await total(u), smokeDaily: await featureCount(s, 'smoke_calls', usage.dayKey()),
    }).toEqual({ free: [9, 10, 1, false], paid: [null, false], zero: [0, 0], smoke: [2, 3, 1, true], ledger: 9, smokeDaily: 2 });
    await admin.query('DELETE FROM ai_usage_monthly WHERE user_id = $1', [s]);
  }, T);

  // ---------- E-24 store down ----------
  test('R5A-P20 E-24 guard: database unreachable: free and smoke return main\'s unavailable shapes, no throw', async () => {
    await usage.endPoolForTests();
    process.env.DATABASE_URL = DEAD_URL;
    try {
      const f = await usage.checkAndConsume({ userId: uid('p20'), tier: 'free', feature: 'chat' });
      const s = await usage.checkAndConsume({ userId: uid('smoke'), tier: 'free', feature: 'chat' });
      expect({ f, s }).toEqual({
        f: { allowed: false, unavailable: true, limit: 10, used: null, upgrade: false },
        s: { allowed: false, limit: 3, used: null, upgrade: false, smoke: true, unavailable: true },
      });
    } finally { await usage.endPoolForTests(); process.env.DATABASE_URL = URL; }
  }, T);

  test('R5A-P21 E-24: database unreachable: allowanceSnapshot resolves { unavailable: true } for free and smoke, no throw', async () => {
    expect(typeof usage.allowanceSnapshot).toBe('function');
    await usage.endPoolForTests();
    process.env.DATABASE_URL = DEAD_URL;
    try {
      const out = [];
      for (const id of [uid('p21'), uid('smoke')]) {
        let snap = null; let threw = null;
        try { snap = await usage.allowanceSnapshot(id, 'free'); } catch (e) { threw = e.message; }
        out.push([threw, !!(snap && snap.unavailable), typeof (snap && snap.remaining) === 'number']);
      }
      expect(out).toEqual([[null, true, false], [null, true, false]]);
    } finally { await usage.endPoolForTests(); process.env.DATABASE_URL = URL; }
  }, T);

  // ---------- E-06 refund untouched ----------
  test('R5A-P22 E-06 guard: refundAiCall gives back exactly one call on its own feature; other features and denied gates untouched', async () => {
    const u = uid('p22'); await seed(u, { insight: 3, chat: 1 });
    const g = await usage.checkAndConsume({ userId: u, tier: 'free', feature: 'chat' });
    const ok = await usage.refundAiCall(g, { userId: u, feature: 'chat' });
    const no = await usage.refundAiCall({ allowed: false, limit: 10, used: 10, upgrade: true }, { userId: u, feature: 'chat' });
    expect({ g, ok, no, chat: await featureCount(u, 'chat'), insight: await featureCount(u, 'insight') })
      .toEqual({ g: { allowed: true, remaining: 5 }, ok: true, no: false, chat: 1, insight: 3 });
  }, T);
});
