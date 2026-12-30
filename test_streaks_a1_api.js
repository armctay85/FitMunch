'use strict';

/**
 * Streaks A1 router without a database: auth and validation answer before any
 * query runs, a deleted account is 401, errors do not leak, and server.js mounts it.
 * Flows against real Postgres are in test_streaks_a1_pg.js.
 */
const fs = require('fs');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createCommitmentsRouter } = require('./lib/commitments-routes');

const SECRET = 'streaks-a1-api-secret';
const UID = '00000000-0000-4000-8000-0000000a2001';
const auth = (extra = {}) => `Bearer ${jwt.sign({ userId: UID, ...extra }, SECRET, { algorithm: 'HS256' })}`;

function makeApp({ userRow = { id: UID, pt_id: null }, boom = false } = {}) {
  const calls = [];
  const client = {
    query: jest.fn(async (sql) => {
      calls.push(String(sql).trim().split(/\s+/).slice(0, 3).join(' '));
      if (boom) throw Object.assign(new Error('secret table detail'), { code: 'XX000' });
      if (/FOR NO KEY UPDATE/.test(sql)) return { rows: userRow ? [userRow] : [] };
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  const pool = { connect: jest.fn(async () => client) };
  const app = express();
  app.use(express.json());
  app.use('/api/commitments', createCommitmentsRouter({ getPool: () => pool, getJwtSecret: () => SECRET, now: () => Date.parse('2026-11-09T00:00:00Z') }));
  return { app, pool, calls };
}
const KEY = { 'Idempotency-Key': 'abcdefgh-12345678' };

describe('auth', () => {
  test.each([
    ['get', '/current'], ['post', ''], ['post', '/sessions'], ['patch', '/00000000-0000-4000-8000-000000000001'],
    ['post', '/00000000-0000-4000-8000-000000000001/end'], ['delete', '/sessions/00000000-0000-4000-8000-000000000001'],
    ['get', '/shares'], ['put', '/shares/00000000-0000-4000-8000-000000000001'], ['delete', '/shares/00000000-0000-4000-8000-000000000001'],
  ])('%s %s without a token is 401 and never touches the database', async (m, p) => {
    const { app, pool } = makeApp();
    const r = await request(app)[m](`/api/commitments${p}`).send({});
    expect(r.status).toBe(401);
    expect(r.body).toMatchObject({ success: false, code: 'unauthorised' });
    expect(pool.connect).not.toHaveBeenCalled();
  });
  test('invalid, wrong-secret, preview, purpose and non-uuid tokens are 401', async () => {
    const { app, pool } = makeApp();
    const heads = ['Bearer junk', `Bearer ${jwt.sign({ userId: UID }, 'other')}`, auth({ preview: true }), auth({ p: 'reset' }),
      `Bearer ${jwt.sign({ userId: 'abc' }, SECRET)}`, `Bearer ${jwt.sign({ userId: UID }, SECRET, { algorithm: 'HS512' })}`, 'Basic abc'];
    for (const h of heads) expect((await request(app).get('/api/commitments/current').set('Authorization', h)).status).toBe(401);
    expect(pool.connect).not.toHaveBeenCalled();
  });
  test('a valid token for a deleted account is 401 and the transaction is rolled back', async () => {
    const { app, calls } = makeApp({ userRow: null });
    const r = await request(app).get('/api/commitments/current').set('Authorization', auth());
    expect(r.status).toBe(401);
    expect(calls).toContain('ROLLBACK');
    expect(calls).not.toContain('COMMIT');
  });
});

describe('validation answers before any query', () => {
  const bad = [
    ['post', '', { lengthWeeks: 5 }],
    ['post', '', { lengthWeeks: 4, sessionsPerWeek: 0 }],
    ['post', '', { lengthWeeks: 4, sessionsPerWeek: 8 }],
    ['post', '', { lengthWeeks: 4, start: 'tomorrow' }],
    ['post', '', { lengthWeeks: 4, timezone: 'Mars/Olympus' }],
    ['patch', '/00000000-0000-4000-8000-000000000001', {}],
    ['patch', '/00000000-0000-4000-8000-000000000001', { sessionsPerWeek: 9 }],
    ['patch', '/00000000-0000-4000-8000-000000000001', { pause: { weeks: 5 } }],
    ['patch', '/not-a-uuid', { sessionsPerWeek: 3 }],
    ['post', '/not-a-uuid/end', {}],
    ['delete', '/sessions/not-a-uuid', undefined],
    ['put', '/shares/not-a-uuid', {}],
    ['delete', '/shares/not-a-uuid', undefined],
  ];
  test.each(bad)('%s %s %j is 400', async (m, p, body) => {
    const { app, pool } = makeApp();
    let q = request(app)[m](`/api/commitments${p}`).set('Authorization', auth());
    if (body !== undefined) q = q.send(body);
    const r = await q;
    expect(r.status).toBe(400);
    expect(r.body.success).toBe(false);
    expect(typeof r.body.code).toBe('string');
    expect(pool.connect).not.toHaveBeenCalled();
  });

  const session = { date: '2026-11-09', activityType: 'Run', durationMin: 30 };
  test('a session needs a valid Idempotency-Key', async () => {
    const { app, pool } = makeApp();
    for (const h of [{}, { 'Idempotency-Key': 'short' }, { 'Idempotency-Key': 'has spaces here!' }]) {
      const r = await request(app).post('/api/commitments/sessions').set('Authorization', auth()).set(h).send(session);
      expect([r.status, r.body.code]).toEqual([400, 'invalid_idempotency_key']);
    }
    expect(pool.connect).not.toHaveBeenCalled();
  });
  test.each([
    [{ ...session, durationMin: 9 }, 'duration_too_short'],
    [{ ...session, durationMin: 0 }, 'duration_too_short'],
    [{ ...session, durationMin: -30 }, 'duration_too_short'],
    [{ ...session, durationMin: 601 }, 'duration_too_long'],
    [{ ...session, durationMin: 30.5 }, 'invalid_duration'],
    [{ ...session, durationMin: '30' }, 'invalid_duration'],
    [{ ...session, durationMin: null }, 'invalid_duration'],
    [{ ...session, date: '2026-02-30' }, 'invalid_date'],
    [{ ...session, date: '2026-11-09T10:00:00Z' }, 'invalid_date'],
    [{ ...session, date: undefined }, 'invalid_date'],
    [{ ...session, activityType: '' }, 'invalid_activity_type'],
    [{ ...session, activityType: 42 }, 'invalid_activity_type'],
    [{ ...session, activityType: 'y'.repeat(41) }, 'invalid_activity_type'],
  ])('session body %j is 400 %s', async (body, code) => {
    const { app, pool } = makeApp();
    const r = await request(app).post('/api/commitments/sessions').set('Authorization', auth()).set(KEY).send(body);
    expect([r.status, r.body.code]).toEqual([400, code]);
    expect(pool.connect).not.toHaveBeenCalled();
  });
  test('an unauthenticated bad body is 401, not 400', async () => {
    const { app } = makeApp();
    expect((await request(app).post('/api/commitments').send({ lengthWeeks: 5 })).status).toBe(401);
  });
});

describe('errors', () => {
  test('a database failure is a generic 500 and rolls back', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { app, calls } = makeApp({ boom: true });
    const r = await request(app).get('/api/commitments/current').set('Authorization', auth());
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toMatch(/secret|XX000|table/);
    expect(calls).toContain('ROLLBACK');
    expect(spy.mock.calls.flat().join(' ')).not.toMatch(/secret table detail/);
    spy.mockRestore();
  });
  test('responses are not cacheable', async () => {
    const { app } = makeApp();
    const r = await request(app).get('/api/commitments/current');
    expect(r.headers['cache-control']).toBe('no-store');
  });
});

describe('wiring', () => {
  const server = fs.readFileSync(require.resolve('./server.js'), 'utf8');
  test('server.js mounts /api/commitments with the session secret and schema check', () => {
    expect(server).toMatch(/app\.use\('\/api\/commitments', require\('\.\/lib\/commitments-routes'\)\.createCommitmentsRouter\(/);
    expect(server).toMatch(/getJwtSecret: \(\) => jwtSecret\(\)/);
    expect(server).toMatch(/ensureSchema: \(\) => require\('\.\/lib\/db-migrate'\)\.ensureSchema\(\)/);
  });
  test('there is no Premium gate in the commitment code', () => {
    for (const f of ['lib/commitments-routes.js', 'lib/commitments-service.js', 'lib/commitments-rules.js']) {
      const src = fs.readFileSync(require.resolve('./' + f), 'utf8');
      expect([f, /subscription_tier|effectiveTier|isPremium|requirePremium|stripe/i.test(src)]).toEqual([f, false]);
    }
  });
  test('the migration is additive: no DROP, no destructive ALTER on existing tables', () => {
    const ddl = require('./lib/db-migrate').DDL;
    const shares = ddl.indexOf('CREATE TABLE IF NOT EXISTS commitment_shares');
    const block = ddl.slice(ddl.indexOf('-- Commitment programs'), ddl.indexOf(');', shares) + 2);
    expect(block).not.toMatch(/\bDROP\b|\bTRUNCATE\b|DELETE FROM/i);
    expect(block).not.toMatch(/ALTER TABLE/i);
    for (const t of ['commitment_programs', 'commitment_weeks', 'commitment_sessions', 'user_badges', 'commitment_shares']) {
      expect(block).toContain(`CREATE TABLE IF NOT EXISTS ${t} `);
    }
  });
});
