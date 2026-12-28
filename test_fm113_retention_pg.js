'use strict';
/**
 * FM-113 retention on real Postgres: DELETE /api/auth/account keeps the user's monthly ai_usage_monthly row
 * (only user_id, month, feature, count, updated_at), and pruneDailyRows removes day: rows older than 90 days
 * while keeping newer day: rows and monthly rows.
 *
 * Needs TEST_DATABASE_URL (CI runs a postgres service). Skipped locally without it; fails in CI if it is
 * missing. Works in its own schema (fm113_retention) and only touches rows this test creates.
 */
const BASE = process.env.TEST_DATABASE_URL;
if (!BASE && process.env.CI) throw new Error('test_fm113_retention_pg: TEST_DATABASE_URL is required in CI');
if (BASE && /neon|supabase|amazonaws|vercel|railway|fitmunch\.com/i.test(BASE)) {
  throw new Error('TEST_DATABASE_URL looks like a real database');
}
const SCHEMA = 'fm113_retention';
const URL = BASE && `${BASE}${BASE.includes('?') ? '&' : '?'}options=${encodeURIComponent(`-c search_path=${SCHEMA}`)}`;
const maybe = BASE ? describe : describe.skip;
const PREV = { url: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL, stripe: process.env.STRIPE_SECRET_KEY };
if (URL) {
  process.env.DATABASE_URL = URL;
  process.env.DATABASE_SSL = '0';
}
delete process.env.STRIPE_SECRET_KEY;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
process.env.STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || 'whsec_fm113';

const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('./server.js');
const aiUsage = require('./lib/ai-usage');
const { ensureSchema, getPool } = require('./lib/db-migrate');
const { endAppPools } = require('./test/end-app-pools');

const USER = '00000000-0000-4000-8000-0000000f1130';
const EMAIL = 'fm113-retention@example.com';
const MONTH = '2026-12';
const OLD_DAY = 'day:2026-08-01';
const NEW_DAY = 'day:2026-12-20';
// A date no other test or earlier call uses: pruneDailyRows runs once per Sydney day per process.
const PRUNE_DATE = new Date('2031-03-15T02:00:00Z');
const bearer = () => `Bearer ${jwt.sign({ userId: USER, name: 'FM113', email: EMAIL }, process.env.JWT_SECRET)}`;

maybe('FM-113 retention: account delete and daily pruning on real Postgres', () => {
  jest.setTimeout(30000);
  let pool;

  const usageRows = async () => (await pool.query(
    'SELECT * FROM ai_usage_monthly WHERE user_id = $1 ORDER BY month, feature', [USER]
  )).rows;

  beforeAll(async () => {
    const { Pool } = require('pg');
    const admin = new Pool({ connectionString: BASE });
    await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await admin.query(`CREATE SCHEMA ${SCHEMA}`);
    await admin.end();
    const ready = await ensureSchema();
    if (!ready) throw new Error('schema was not ensured');
    pool = getPool();
    await pool.query('DELETE FROM ai_usage_monthly WHERE user_id = $1', [USER]);
    await pool.query('DELETE FROM users WHERE id = $1', [USER]);
    await pool.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, 'FM113', 'x')", [USER, EMAIL]);
    await pool.query(
      `INSERT INTO ai_usage_monthly (user_id, month, feature, count, updated_at) VALUES
        ($1, $2, 'coach_plan', 3, now() - interval '200 days'),
        ($1, $3, 'receipt_scan', 2, now() - interval '100 days'),
        ($1, $4, 'receipt_scan', 1, now() - interval '10 days')`,
      [USER, MONTH, OLD_DAY, NEW_DAY]
    );
  });

  afterAll(async () => {
    if (pool) await pool.query('DELETE FROM ai_usage_monthly WHERE user_id = $1', [USER]).catch(() => {});
    await endAppPools();
    for (const [k, v] of [['DATABASE_URL', PREV.url], ['DATABASE_SSL', PREV.ssl], ['STRIPE_SECRET_KEY', PREV.stripe]]) {
      if (v == null) delete process.env[k]; else process.env[k] = v;
    }
  });

  test('deleting the account removes the user but keeps the monthly usage row with only the five fields', async () => {
    const res = await request(app).delete('/api/auth/account').set('Authorization', bearer());
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const left = await pool.query('SELECT COUNT(*)::int AS n FROM users WHERE id = $1', [USER]);
    expect(left.rows[0].n).toBe(0);

    const monthly = (await usageRows()).find((r) => r.month === MONTH);
    expect(monthly).toBeDefined();
    expect(Object.keys(monthly).sort()).toEqual(['count', 'feature', 'month', 'updated_at', 'user_id']);
    expect(monthly.user_id).toBe(USER);
    expect(monthly.feature).toBe('coach_plan');
    expect(monthly.count).toBe(3);
    expect(monthly.updated_at).toBeInstanceOf(Date);
  });

  test('pruneDailyRows removes day: rows older than 90 days and keeps newer day: rows and monthly rows', async () => {
    const before = await usageRows();
    expect(before.map((r) => r.month).sort()).toEqual([MONTH, NEW_DAY, OLD_DAY].sort());

    await aiUsage.pruneDailyRows(PRUNE_DATE);

    const after = (await usageRows()).map((r) => r.month).sort();
    expect(after).toEqual([MONTH, NEW_DAY].sort());
    expect(after).not.toContain(OLD_DAY);
  });
});
