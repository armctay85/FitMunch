'use strict';

/**
 * Streaks A1 against real Postgres: auth, validation, idempotency, programs,
 * weeks, grace, pause, end, 12-week completion, continuity, coach consent,
 * isolation and cascade. The clock is injected so weeks can be stepped through.
 *
 * Needs TEST_DATABASE_URL (CI runs a postgres service). Skipped locally without it; fails in CI if missing.
 */
const BASE = process.env.TEST_DATABASE_URL;
if (!BASE && process.env.CI) throw new Error('test_streaks_a1_pg: TEST_DATABASE_URL is required in CI');
if (BASE && /neon|supabase|amazonaws|vercel|fitmunch\.com/i.test(BASE)) throw new Error('TEST_DATABASE_URL looks like a real database');
const SCHEMA = 'streaks_a1_test';
const URL = BASE && `${BASE}${BASE.includes('?') ? '&' : '?'}options=${encodeURIComponent(`-c search_path=${SCHEMA}`)}`;
const maybe = BASE ? describe : describe.skip;

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const R = require('./lib/commitments-rules');

const SECRET = 'streaks-a1-test-secret';
const TZ = 'Australia/Melbourne';
const U1 = '00000000-0000-4000-8000-0000000a1001';
const U2 = '00000000-0000-4000-8000-0000000a1002';
const COACH = '00000000-0000-4000-8000-0000000a10c1';
const COACH2 = '00000000-0000-4000-8000-0000000a10c2';
const tok = (id, extra = {}) => `Bearer ${jwt.sign({ userId: id, ...extra }, SECRET, { algorithm: 'HS256' })}`;

let pool;
let app;
let NOW;
const at = (date, hh = 10) => R.zonedMidnightMs(date, TZ) + hh * 3600000;
const setNow = (date, hh = 10) => { NOW = at(date, hh); };
let keySeq = 0;
const newKey = () => `test-key-${Date.now()}-${++keySeq}-abcdef`;

function api(method, path, user, body, headers = {}) {
  let r = request(app)[method](`/api/commitments${path}`);
  if (user) r = r.set('Authorization', user.startsWith('Bearer') ? user : tok(user));
  for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
  return body === undefined ? r : r.send(body);
}
const current = async (u = U1) => (await api('get', '/current', u)).body;
const create = (u, body) => api('post', '', u, body);
const log = (u, date, o = {}) => api('post', '/sessions', u, { date, activityType: o.type || 'Run', durationMin: o.dur || 30 }, { 'Idempotency-Key': o.key || newKey() });

beforeAll(async () => {
  if (!BASE) return;
  const { Pool } = require('pg');
  const admin = new Pool({ connectionString: BASE });
  await admin.query(`drop schema if exists ${SCHEMA} cascade; create schema ${SCHEMA}`);
  await admin.end();
  pool = new Pool({ connectionString: URL });
  await pool.query(require('./lib/db-migrate').DDL);
  const { createCommitmentsRouter } = require('./lib/commitments-routes');
  app = express();
  app.use(express.json());
  app.use('/api/commitments', createCommitmentsRouter({ getPool: () => pool, getJwtSecret: () => SECRET, now: () => NOW }));
});
beforeEach(async () => {
  if (!BASE) return;
  await pool.query('delete from users where id = any($1)', [[U1, U2, COACH, COACH2]]);
  await pool.query(
    `insert into users(id, email, name, password_hash, role) values
       ($1,'a1-a@example.test','Ann','x','client'), ($2,'a1-b@example.test','Bob','x','client'),
       ($3,'a1-c@example.test','Coach One','x','pt'), ($4,'a1-d@example.test','Coach Two','x','pt')`,
    [U1, U2, COACH, COACH2]
  );
  setNow('2026-11-09', 10); // a Monday
});
afterAll(async () => { if (pool) await pool.end(); });

maybe('auth', () => {
  test('every route needs a signed-in user', async () => {
    const calls = [
      ['get', '/current'], ['post', ''], ['post', '/sessions'], ['delete', `/sessions/${U2}`], ['patch', `/${U2}`],
      ['post', `/${U2}/end`], ['get', '/shares'], ['put', `/shares/${COACH}`], ['delete', `/shares/${COACH}`],
    ];
    for (const [m, p] of calls) {
      const r = await api(m, p, null, {});
      expect([m, p, r.status]).toEqual([m, p, 401]);
    }
  });
  test('bad, preview, purpose and non-uuid tokens are 401', async () => {
    expect((await api('get', '/current', 'Bearer nope')).status).toBe(401);
    expect((await api('get', '/current', jwt.sign({ userId: U1 }, 'wrong-secret'))).status).toBe(401);
    expect((await api('get', '/current', tok(U1, { preview: true }))).status).toBe(401);
    expect((await api('get', '/current', tok(U1, { p: 'reset' }))).status).toBe(401);
    expect((await api('get', '/current', tok('not-a-uuid'))).status).toBe(401);
  });
  test('a valid token for a deleted account is 401', async () => {
    await pool.query('delete from users where id = $1', [U2]);
    expect((await api('get', '/current', U2)).status).toBe(401);
  });
  test('free for any signed-in user, no tier check', async () => {
    await pool.query("update users set subscription_tier = 'free', subscription_expires_at = null where id = $1", [U1]);
    expect((await create(U1, { lengthWeeks: 4 })).status).toBe(201);
  });
});

maybe('create, read, validation', () => {
  test('no program yet', async () => {
    const b = await current();
    expect(b).toMatchObject({ success: true, program: null, weeks: [], sessions: [], streak: { current: 0, best: 0 }, badges: [] });
  });
  test('defaults: 3 a week, next Monday (today when it is Monday)', async () => {
    const r = await create(U1, { lengthWeeks: 4 });
    expect(r.status).toBe(201);
    expect(r.body.program).toMatchObject({ status: 'active', lengthWeeks: 4, timezone: TZ, startWeek: '2026-11-09', warmUpStart: null, endWeek: '2026-11-30', endDate: '2026-12-06', sessionsPerWeek: 3 });
    expect(r.body.weeks.map((w) => [w.weekStart, w.targetN, w.state])).toEqual([
      ['2026-11-09', 3, 'open'], ['2026-11-16', 3, 'open'], ['2026-11-23', 3, 'open'], ['2026-11-30', 3, 'open'],
    ]);
    expect(r.body.thisWeek).toMatchObject({ weekStart: '2026-11-09', countedSessions: 0, targetN: 3 });
  });
  test('midweek next Monday start is upcoming with no warm-up; midweek today start is active with a warm-up', async () => {
    setNow('2026-11-11'); // Wednesday
    const a = await create(U1, { lengthWeeks: 12, sessionsPerWeek: 5 });
    expect(a.body.program).toMatchObject({ status: 'upcoming', startWeek: '2026-11-16', warmUpStart: null, lengthWeeks: 12, sessionsPerWeek: 5, endDate: '2027-02-07' });
    expect(a.body.weeks).toHaveLength(12);
    const b = await create(U2, { lengthWeeks: 4, start: 'today' });
    expect(b.body.program).toMatchObject({ status: 'active', startWeek: '2026-11-16', warmUpStart: '2026-11-11' });
  });
  test('one active or upcoming program per user', async () => {
    expect((await create(U1, { lengthWeeks: 4 })).status).toBe(201);
    const again = await create(U1, { lengthWeeks: 12 });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('program_exists');
    expect((await pool.query('select count(*)::int n from commitment_programs where user_id=$1', [U1])).rows[0].n).toBe(1);
    expect((await create(U2, { lengthWeeks: 4 })).status).toBe(201);
  });
  test('the database refuses a second open program and two primaries on a day', async () => {
    await create(U1, { lengthWeeks: 4 });
    await expect(pool.query("insert into commitment_programs(user_id,length_weeks,start_week,status) values ($1,4,'2026-11-16','upcoming')", [U1])).rejects.toMatchObject({ code: '23505' });
    const pid = (await pool.query('select id from commitment_programs where user_id=$1', [U1])).rows[0].id;
    const ins = (k) => pool.query("insert into commitment_sessions(user_id,program_id,local_date,activity_type,duration_min,dedupe_key) values ($1,$2,'2026-11-09','Run',30,$3)", [U1, pid, k]);
    await ins('k1');
    await expect(ins('k2')).rejects.toMatchObject({ code: '23505' });
    await expect(pool.query("insert into commitment_sessions(user_id,program_id,local_date,activity_type,duration_min,dedupe_key) values ($1,$2,'2026-11-10','Run',9,'k3')", [U1, pid])).rejects.toMatchObject({ code: '23514' });
  });
  test('validation', async () => {
    for (const body of [{}, { lengthWeeks: 8 }, { lengthWeeks: 4, sessionsPerWeek: 0 }, { lengthWeeks: 4, sessionsPerWeek: 8 },
      { lengthWeeks: 4, sessionsPerWeek: 'x' }, { lengthWeeks: 4, start: 'later' }, { lengthWeeks: 4, timezone: 'Nowhere/Land' }]) {
      const r = await create(U1, body);
      expect([JSON.stringify(body), r.status]).toEqual([JSON.stringify(body), 400]);
      expect(r.body.success).toBe(false);
    }
    expect((await pool.query('select count(*)::int n from commitment_programs')).rows[0].n).toBe(0);
  });
  test('a program can use another IANA zone, week maths follow it', async () => {
    const r = await create(U1, { lengthWeeks: 4, timezone: 'America/New_York' });
    expect(r.body.program.timezone).toBe('America/New_York');
    // 10:00 Monday in Melbourne is still Sunday evening in New York, so "today" there is 8 Nov.
    expect(R.localDate(NOW, 'America/New_York')).toBe('2026-11-08');
    expect(r.body.program).toMatchObject({ startWeek: '2026-11-09', status: 'upcoming', warmUpStart: null });
  });
});

maybe('manual session log', () => {
  beforeEach(async () => { await create(U1, { lengthWeeks: 4, sessionsPerWeek: 3 }); });

  test('spec done check: log one session, reload, see 1 of 3; pause one week moves the end date one week', async () => {
    const r = await log(U1, '2026-11-09');
    expect(r.status).toBe(201);
    expect(r.body.thisWeek).toMatchObject({ countedSessions: 1, targetN: 3 });
    const reload = await current();
    expect(reload.thisWeek).toMatchObject({ countedSessions: 1, targetN: 3 });
    expect(reload.sessions).toHaveLength(1);
    expect(reload.sessions[0]).toMatchObject({ localDate: '2026-11-09', activityType: 'Run', durationMin: 30, source: 'manual', counted: true, extra: false, warmUp: false });
    const before = reload.program.endDate;
    const p = await api('patch', `/${reload.program.id}`, U1, { pause: { weeks: 1 } });
    expect(p.status).toBe(200);
    expect(R.daysBetween(before, p.body.program.endDate)).toBe(7);
    expect(p.body.program.pause).toMatchObject({ startWeek: '2026-11-16', weeks: 1, started: false, cancellable: true });
    expect(p.body.weeks.map((w) => w.state)).toEqual(['open', 'paused', 'open', 'open', 'open']);
  });
  test('future dates and sessions under 10 minutes are rejected', async () => {
    const f = await log(U1, '2026-11-10');
    expect([f.status, f.body.code]).toEqual([400, 'future_date']);
    const s = await log(U1, '2026-11-09', { dur: 9 });
    expect([s.status, s.body.code]).toEqual([400, 'duration_too_short']);
    expect((await current()).sessions).toHaveLength(0);
  });
  test('Idempotency-Key is required and validated; body is validated', async () => {
    const body = { date: '2026-11-09', activityType: 'Run', durationMin: 30 };
    expect((await api('post', '/sessions', U1, body)).body.code).toBe('invalid_idempotency_key');
    expect((await api('post', '/sessions', U1, body, { 'Idempotency-Key': 'short' })).status).toBe(400);
    for (const bad of [{}, { ...body, date: '2026-13-01' }, { ...body, activityType: '' }, { ...body, durationMin: 'x' }, { ...body, durationMin: 601 }]) {
      expect((await api('post', '/sessions', U1, bad, { 'Idempotency-Key': newKey() })).status).toBe(400);
    }
  });
  test('idempotent per request id: a retry returns the same session, once', async () => {
    const key = newKey();
    const a = await log(U1, '2026-11-09', { key });
    const b = await log(U1, '2026-11-09', { key });
    const c = await log(U1, '2026-11-09', { key });
    expect([a.status, b.status, c.status]).toEqual([201, 200, 200]);
    expect([a.body.replayed, b.body.replayed]).toEqual([false, true]);
    expect(b.body.sessionId).toBe(a.body.sessionId);
    expect((await pool.query('select count(*)::int n from commitment_sessions where user_id=$1', [U1])).rows[0].n).toBe(1);
    expect(b.body.thisWeek.countedSessions).toBe(1);
  });
  test('the same key with a different session is 409; another user can reuse the key', async () => {
    const key = newKey();
    await log(U1, '2026-11-09', { key });
    const diff = await log(U1, '2026-11-09', { key, dur: 45 });
    expect([diff.status, diff.body.code]).toEqual([409, 'idempotency_key_reused']);
    await create(U2, { lengthWeeks: 4 });
    expect((await log(U2, '2026-11-09', { key })).status).toBe(201);
  });
  test('concurrent retries with one key create one session', async () => {
    const key = newKey();
    const rs = await Promise.all([1, 2, 3, 4].map(() => log(U1, '2026-11-09', { key })));
    expect(rs.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await pool.query('select count(*)::int n from commitment_sessions where user_id=$1', [U1])).rows[0].n).toBe(1);
  });
  test('one counted session a day; the rest are extras; deleting the primary promotes an extra', async () => {
    const a = await log(U1, '2026-11-09', { type: 'Run' });
    const b = await log(U1, '2026-11-09', { type: 'Swim' });
    expect(b.body.thisWeek.countedSessions).toBe(1);
    expect(b.body.thisWeek.extraSessions).toBe(1);
    expect(b.body.sessions.map((s) => [s.activityType, s.counted, s.extra])).toEqual([['Run', true, false], ['Swim', false, true]]);
    const del = await api('delete', `/sessions/${a.body.sessionId}`, U1);
    expect(del.status).toBe(200);
    expect(del.body.thisWeek.countedSessions).toBe(1);
    expect(del.body.sessions.map((s) => [s.activityType, s.counted])).toEqual([['Swim', true]]);
  });
  test('undo: delete tombstones the row, is repeatable, and a late retry does not bring it back', async () => {
    const key = newKey();
    const a = await log(U1, '2026-11-09', { key });
    const d1 = await api('delete', `/sessions/${a.body.sessionId}`, U1);
    const d2 = await api('delete', `/sessions/${a.body.sessionId}`, U1);
    expect([d1.status, d2.status]).toEqual([200, 200]);
    expect(d1.body.sessions).toHaveLength(0);
    const row = (await pool.query('select deleted_at from commitment_sessions where id=$1', [a.body.sessionId])).rows[0];
    expect(row.deleted_at).not.toBeNull();
    const retry = await log(U1, '2026-11-09', { key });
    expect(retry.status).toBe(200);
    expect(retry.body.sessions).toHaveLength(0);
    const fresh = await log(U1, '2026-11-09'); // a new request id works again
    expect(fresh.status).toBe(201);
    expect(fresh.body.thisWeek.countedSessions).toBe(1);
  });
  test('only the owner can delete; unknown and bad ids', async () => {
    const a = await log(U1, '2026-11-09');
    expect((await api('delete', `/sessions/${a.body.sessionId}`, U2)).status).toBe(404);
    expect((await api('delete', `/sessions/${COACH}`, U1)).status).toBe(404);
    expect((await api('delete', '/sessions/not-a-uuid', U1)).status).toBe(400);
    expect((await current()).sessions).toHaveLength(1);
  });
  test('7-day window: today and the previous 6 days; not before the program', async () => {
    setNow('2026-11-16'); // week 2 Monday
    expect((await log(U1, '2026-11-10')).status).toBe(201); // 6 days back
    const old = await log(U1, '2026-11-09'); // 7 days back
    expect([old.status, old.body.code]).toEqual([400, 'date_too_old']);
    await api('post', `/${(await current()).program.id}/end`, U1);
    await create(U1, { lengthWeeks: 4, start: 'today' }); // today is Monday: starts today
    const before = await log(U1, '2026-11-15');
    expect([before.status, before.body.code]).toEqual([400, 'before_program']);
  });
  test('upcoming program with no warm-up refuses sessions before it starts', async () => {
    await pool.query('delete from users where id = $1', [U2]);
    await pool.query("insert into users(id,email,name,password_hash) values ($1,'a1-b@example.test','Bob','x')", [U2]);
    setNow('2026-11-11');
    await create(U2, { lengthWeeks: 4 });
    const r = await log(U2, '2026-11-11');
    expect([r.status, r.body.code]).toEqual([400, 'before_program']);
  });
  test('warm-up sessions are stored but belong to no counted week', async () => {
    await pool.query('delete from users where id = $1', [U2]);
    await pool.query("insert into users(id,email,name,password_hash) values ($1,'a1-b@example.test','Bob','x')", [U2]);
    setNow('2026-11-11');
    await create(U2, { lengthWeeks: 4, start: 'today', sessionsPerWeek: 1 });
    const r = await log(U2, '2026-11-11');
    expect(r.status).toBe(201);
    expect(r.body.sessions[0]).toMatchObject({ warmUp: true, counted: false });
    expect(r.body.weeks.every((w) => w.countedSessions === 0)).toBe(true);
    expect(r.body.streak.current).toBe(0);
  });
  test('no program means 409', async () => {
    expect((await log(U2, '2026-11-09')).body.code).toBe('no_program');
  });
});

maybe('weeks, streak and grace through the calendar', () => {
  test('spec done check: 3,3,1,3 ends on 3 with one grace; after a delete the same data recomputes', async () => {
    const created = await create(U1, { lengthWeeks: 4, sessionsPerWeek: 3 });
    const pid = created.body.program.id;
    setNow('2026-11-12'); // Thu wk1
    for (const d of ['2026-11-09', '2026-11-10', '2026-11-11']) expect((await log(U1, d)).status).toBe(201);
    expect((await current()).streak.current).toBe(1);
    setNow('2026-11-19'); // Thu wk2
    const wk2 = [];
    for (const d of ['2026-11-16', '2026-11-17', '2026-11-18']) wk2.push((await log(U1, d)).body.sessionId);
    expect((await current()).streak.current).toBe(2);
    setNow('2026-11-26'); // Thu wk3, one session only
    await log(U1, '2026-11-24');
    let b = await current();
    expect(b.weeks.map((w) => w.state)).toEqual(['kept', 'kept', 'open', 'open']);
    expect(b.streak.current).toBe(2);
    setNow('2026-12-03'); // Thu wk4, wk3 is final (Wed 2 Dec)
    for (const d of ['2026-11-30', '2026-12-01', '2026-12-02']) await log(U1, d);
    b = await current();
    expect(b.weeks.map((w) => w.state)).toEqual(['kept', 'kept', 'grace', 'kept']);
    expect(b.streak).toMatchObject({ current: 3, best: 3, graceUsedInBlock: true, block: 1 });
    const rows = (await pool.query('select to_char(week_start,$2) ws, state, counted_sessions c, finalised_at is not null f from commitment_weeks where program_id=$1 order by week_start', [pid, 'YYYY-MM-DD'])).rows;
    expect(rows.map((r) => [r.state, r.c, r.f])).toEqual([['kept', 3, true], ['kept', 3, true], ['grace', 1, true], ['kept', 3, false]]);
    // Data deletion recomputes: remove a week-2 session after the week closed -> week 2 is a miss.
    const del = await api('delete', `/sessions/${wk2[0]}`, U1);
    expect(del.body.weeks.map((w) => w.state)).toEqual(['kept', 'grace', 'missed', 'kept']);
    expect(del.body.streak.current).toBe(1);
    expect(del.body.streak.best).toBe(1); // best is recomputed from the corrected data
  });
  test('second miss in the block resets to 0; finishing leaves best and an outcome', async () => {
    await create(U1, { lengthWeeks: 4, sessionsPerWeek: 3 });
    setNow('2026-11-12');
    for (const d of ['2026-11-09', '2026-11-10', '2026-11-11']) await log(U1, d);
    setNow('2026-11-19');
    await log(U1, '2026-11-16');
    setNow('2026-11-26');
    await log(U1, '2026-11-24');
    setNow('2026-12-03');
    await log(U1, '2026-11-30');
    setNow('2026-12-08', 12); // Tuesday after the program; wk4 is not final until Wednesday
    let b = await current();
    expect(b.program.status).toBe('completed');
    expect(b.weeks[3]).toMatchObject({ state: 'open', provisional: true });
    expect(b.outcome.finished).toBe(false);
    // Sunday can still be logged on the Tuesday after the program completes
    expect((await log(U1, '2026-12-06')).status).toBe(201);
    setNow('2026-12-09', 12);
    const closed = await log(U1, '2026-12-06', { dur: 40 });
    expect([closed.status, closed.body.code]).toEqual([400, 'week_closed']);
    b = await current();
    expect(b.weeks.map((w) => w.state)).toEqual(['kept', 'grace', 'missed', 'missed']);
    expect(b.streak).toMatchObject({ current: 0, best: 1 });
    expect(b.outcome).toMatchObject({ finished: true, fullProgram: false, keptWeeks: 1, graceWeeks: 1, missedWeeks: 2 });
  });
  test('a repeat read writes nothing (the sync is stable)', async () => {
    await create(U1, { lengthWeeks: 4, sessionsPerWeek: 3 });
    setNow('2026-12-09');
    await current(); // first read settles the weeks
    const snap = async () => (await pool.query('select xmin::text x, week_start from commitment_weeks order by week_start')).rows.map((r) => r.x).join();
    const pgx = async () => (await pool.query('select xmin::text x from commitment_programs')).rows.map((r) => r.x).join();
    const a = [await snap(), await pgx()];
    await current();
    await current();
    expect([await snap(), await pgx()]).toEqual(a);
  });
  test('reading late (nobody opened the app) gives the same answer as reading on time', async () => {
    await create(U1, { lengthWeeks: 4, sessionsPerWeek: 3 });
    setNow('2026-11-12');
    for (const d of ['2026-11-09', '2026-11-10', '2026-11-11']) await log(U1, d);
    setNow('2027-03-01');
    const b = await current();
    expect(b.program.status).toBe('completed');
    expect(b.weeks.map((w) => w.state)).toEqual(['kept', 'grace', 'missed', 'missed']);
    expect(b.streak).toMatchObject({ current: 0, best: 1 });
  });
  test('12 weeks all kept: completion outcome, then a program the same Monday carries the streak', async () => {
    await create(U1, { lengthWeeks: 12, sessionsPerWeek: 1 });
    for (let i = 0; i < 12; i++) {
      setNow(R.addDays('2026-11-09', 7 * i));
      expect((await log(U1, R.addDays('2026-11-09', 7 * i))).status).toBe(201);
    }
    setNow('2027-02-01', 9); // the Monday after week 12
    let b = await current();
    expect(b.program).toMatchObject({ status: 'completed', lengthWeeks: 12, endDate: '2027-01-31' });
    expect(b.streak).toMatchObject({ current: 12, best: 12 });
    expect(b.outcome).toMatchObject({ keptWeeks: 12, graceWeeks: 0, missedWeeks: 0, fullProgram: true }); // week 12 already reached N
    setNow('2027-02-01', 20);
    const next = await create(U1, { lengthWeeks: 4, sessionsPerWeek: 2 }); // starts today (Monday)
    expect(next.status).toBe(201);
    expect(next.body.program.startWeek).toBe('2027-02-01');
    expect(next.body.streak.current).toBe(12); // carried
    const first = await log(U1, '2027-02-01');
    expect(first.body.streak.current).toBe(12);
    setNow('2027-02-02');
    expect((await log(U1, '2027-02-02')).status).toBe(201);
    const k = (await current());
    expect(k.streak).toMatchObject({ current: 13, best: 13 });
    const done = (await pool.query("select status from commitment_programs where user_id=$1 order by start_week", [U1])).rows.map((r) => r.status);
    expect(done).toEqual(['completed', 'active']);
  });
  test('a program that starts after a gap does not carry the streak', async () => {
    await create(U1, { lengthWeeks: 4, sessionsPerWeek: 1 });
    for (let i = 0; i < 4; i++) { setNow(R.addDays('2026-11-09', 7 * i)); await log(U1, R.addDays('2026-11-09', 7 * i)); }
    setNow('2026-12-09'); // Wednesday after the program: the continuing Monday is gone
    let b = await current();
    expect(b.streak).toMatchObject({ current: 0, best: 4 });
    const n = await create(U1, { lengthWeeks: 4, start: 'next_monday' });
    expect(n.body.program.startWeek).toBe('2026-12-14');
    expect(n.body.streak).toMatchObject({ current: 0, best: 4 });
  });
  test('ending early keeps history, resets the current streak, allows a new program', async () => {
    const c = await create(U1, { lengthWeeks: 4, sessionsPerWeek: 1 });
    await log(U1, '2026-11-09');
    const end = await api('post', `/${c.body.program.id}/end`, U1);
    expect(end.status).toBe(200);
    expect(end.body.program).toMatchObject({ status: 'ended' });
    expect(end.body.program.endedAt).toBeTruthy();
    expect(end.body.sessions).toHaveLength(1);
    expect(end.body.streak).toMatchObject({ current: 0, best: 1 });
    expect(end.body.outcome).toMatchObject({ finished: false, fullProgram: false });
    expect((await api('post', `/${c.body.program.id}/end`, U1)).body.code).toBe('not_open');
    expect((await api('patch', `/${c.body.program.id}`, U1, { sessionsPerWeek: 4 })).body.code).toBe('not_open');
    expect((await log(U1, '2026-11-09', { type: 'Swim' })).body.code).toBe('no_program');
    setNow('2026-11-16');
    const again = await create(U1, { lengthWeeks: 4 });
    expect(again.status).toBe(201);
    expect(again.body.streak).toMatchObject({ current: 0, best: 1 });
    // the later weeks of the ended program never become misses
    setNow('2027-06-01');
    const old = (await pool.query("select state from commitment_weeks w join commitment_programs p on p.id=w.program_id where p.status='ended' order by week_start")).rows.map((r) => r.state);
    await current();
    const after = (await pool.query("select state from commitment_weeks w join commitment_programs p on p.id=w.program_id where p.status='ended' order by week_start")).rows.map((r) => r.state);
    expect(after).toEqual(old);
    expect(after).not.toContain('missed');
  });
});

maybe('edit target and pause', () => {
  test('a new N applies from next Monday; earlier weeks keep theirs', async () => {
    const c = await create(U1, { lengthWeeks: 4, sessionsPerWeek: 3 });
    setNow('2026-11-18'); // Wed of week 2
    const r = await api('patch', `/${c.body.program.id}`, U1, { sessionsPerWeek: 5 });
    expect(r.status).toBe(200);
    expect(r.body.weeks.map((w) => w.targetN)).toEqual([3, 3, 5, 5]);
    expect(r.body.program.sessionsPerWeek).toBe(3); // this week keeps its target
    expect((await api('patch', `/${c.body.program.id}`, U1, { sessionsPerWeek: 8 })).status).toBe(400);
    expect((await api('patch', `/${c.body.program.id}`, U1, { sessionsPerWeek: 4, lengthWeeks: 12 })).status).toBe(400);
    expect((await api('patch', `/${c.body.program.id}`, U1, { lengthWeeks: 12 })).status).toBe(400);
  });
  test('an upcoming program changes in full; the last week cannot be edited', async () => {
    setNow('2026-11-11');
    const c = await create(U1, { lengthWeeks: 4, sessionsPerWeek: 3 });
    const r = await api('patch', `/${c.body.program.id}`, U1, { sessionsPerWeek: 2 });
    expect(r.body.weeks.map((w) => w.targetN)).toEqual([2, 2, 2, 2]);
    setNow('2026-12-09'); // inside the last week (7 - 13 Dec)
    const last = await api('patch', `/${c.body.program.id}`, U1, { sessionsPerWeek: 4 });
    expect([last.status, last.body.code]).toEqual([409, 'no_weeks_left']);
  });
  test('pause rules: once, 1 or 2 weeks, upcoming only, cancel before it starts', async () => {
    const c = await create(U1, { lengthWeeks: 4, sessionsPerWeek: 3 });
    const id = c.body.program.id;
    const P = (b) => api('patch', `/${id}`, U1, b);
    expect((await P({ pause: { weeks: 3 } })).status).toBe(400);
    expect((await P({ pause: { weeks: 1, startWeek: '2026-11-09' } })).body.code).toBe('pause_too_early'); // this week
    expect((await P({ pause: { weeks: 1, startWeek: '2027-03-01' } })).body.code).toBe('pause_out_of_range');
    expect((await P({ cancelPause: true })).body.code).toBe('no_pause');
    const two = await P({ pause: { weeks: 2, startWeek: '2026-11-23' } });
    expect(two.status).toBe(200);
    expect(two.body.weeks.map((w) => [w.weekStart, w.state])).toEqual([
      ['2026-11-09', 'open'], ['2026-11-16', 'open'], ['2026-11-23', 'paused'], ['2026-11-30', 'paused'], ['2026-12-07', 'open'], ['2026-12-14', 'open'],
    ]);
    expect(two.body.program.endDate).toBe('2026-12-20');
    expect((await P({ pause: { weeks: 1 } })).body.code).toBe('pause_used');
    const cancel = await P({ cancelPause: true });
    expect(cancel.body.weeks.map((w) => w.state)).toEqual(['open', 'open', 'open', 'open']);
    expect(cancel.body.program).toMatchObject({ endDate: '2026-12-06', pause: null });
    expect((await P({ pause: { weeks: 1 } })).status).toBe(200); // pausing is available again after cancelling
    setNow('2026-11-16'); // the paused week (16 Nov) has begun
    expect((await P({ cancelPause: true })).body.code).toBe('pause_started');
  });
  test('paused weeks keep the streak and use no grace; the program ends later', async () => {
    const c = await create(U1, { lengthWeeks: 4, sessionsPerWeek: 1 });
    const id = c.body.program.id;
    setNow('2026-11-10');
    await log(U1, '2026-11-09');
    await api('patch', `/${id}`, U1, { pause: { weeks: 1 } }); // pauses 16 Nov
    setNow('2026-11-26');
    await log(U1, '2026-11-23');
    setNow('2026-12-03');
    let b = await current();
    expect(b.weeks.map((w) => w.state)).toEqual(['kept', 'paused', 'kept', 'open', 'open']);
    expect(b.streak).toMatchObject({ current: 2, graceUsedInBlock: false });
    expect(b.program.status).toBe('active');
    setNow('2026-12-14', 9); // 4 counted weeks are not done until week 5 ends on 13 Dec... end Monday is 14 Dec
    b = await current();
    expect(b.program.status).toBe('completed');
  });
  test('another user cannot touch a program (404)', async () => {
    const c = await create(U1, { lengthWeeks: 4 });
    const id = c.body.program.id;
    expect((await api('patch', `/${id}`, U2, { sessionsPerWeek: 5 })).status).toBe(404);
    expect((await api('post', `/${id}/end`, U2)).status).toBe(404);
    expect((await api('patch', '/not-a-uuid', U1, { sessionsPerWeek: 5 })).status).toBe(400);
    expect((await current()).program.status).toBe('active');
    expect((await current(U2)).program).toBeNull();
  });
});

maybe('coach consent (stored only)', () => {
  beforeEach(async () => {
    await pool.query("insert into pt_clients(pt_id, client_id, status) values ($1,$2,'active')", [COACH, U1]);
    await pool.query('update users set pt_id=$1 where id=$2', [COACH, U1]);
  });
  test('off by default, grant, list, revoke, re-grant', async () => {
    let l = await api('get', '/shares', U1);
    expect(l.body.shares).toEqual([{ coachId: COACH, coachName: 'Coach One', granted: false, grantedAt: null, revokedAt: null, consentVersion: null }]);
    const g = await api('put', `/shares/${COACH}`, U1);
    expect(g.status).toBe(200);
    expect(g.body.share).toMatchObject({ coachId: COACH, granted: true, revokedAt: null, consentVersion: 1 });
    const again = await api('put', `/shares/${COACH}`, U1);
    expect(again.body.share.grantedAt).toBe(g.body.share.grantedAt);
    const rv = await api('delete', `/shares/${COACH}`, U1);
    expect(rv.body.share).toMatchObject({ granted: false });
    expect(rv.body.share.revokedAt).toBeTruthy();
    expect((await api('delete', `/shares/${COACH}`, U1)).status).toBe(200); // repeat is fine
    const re = await api('put', `/shares/${COACH}`, U1);
    expect(re.body.share).toMatchObject({ granted: true, revokedAt: null });
    expect((await pool.query('select count(*)::int n from commitment_shares')).rows[0].n).toBe(1);
  });
  test('only the linked coach; others and strangers get 403; nothing stored', async () => {
    expect((await api('put', `/shares/${COACH2}`, U1)).body.code).toBe('not_your_coach');
    expect((await api('put', `/shares/${COACH}`, U2)).status).toBe(403);
    expect((await api('put', '/shares/zzz', U1)).status).toBe(400);
    expect((await api('delete', `/shares/${COACH2}`, U1)).status).toBe(404);
    expect((await pool.query('select count(*)::int n from commitment_shares')).rows[0].n).toBe(0);
    expect((await api('get', '/shares', U2)).body.shares).toEqual([]);
  });
  test('an unlinked client can still revoke', async () => {
    await api('put', `/shares/${COACH}`, U1);
    await pool.query("update pt_clients set status='removed' where client_id=$1", [U1]);
    expect((await api('get', '/shares', U1)).body.shares).toEqual([]);
    const rv = await api('delete', `/shares/${COACH}`, U1);
    expect(rv.body.share.granted).toBe(false);
    expect((await api('put', `/shares/${COACH}`, U1)).status).toBe(403);
  });
});

maybe('account deletion', () => {
  test('all commitment data cascades', async () => {
    await pool.query("insert into pt_clients(pt_id, client_id, status) values ($1,$2,'active')", [COACH, U1]);
    await pool.query('update users set pt_id=$1 where id=$2', [COACH, U1]);
    await create(U1, { lengthWeeks: 4 });
    await log(U1, '2026-11-09');
    await api('put', `/shares/${COACH}`, U1);
    await pool.query("insert into user_badges(user_id, badge_key) values ($1,'first_session')", [U1]);
    await pool.query('delete from users where id=$1', [U1]);
    for (const t of ['commitment_programs', 'commitment_weeks', 'commitment_sessions', 'commitment_shares', 'user_badges']) {
      expect([t, (await pool.query(`select count(*)::int n from ${t}`)).rows[0].n]).toEqual([t, 0]);
    }
  });
  test('removing a coach removes only the share', async () => {
    await pool.query("insert into pt_clients(pt_id, client_id, status) values ($1,$2,'active')", [COACH, U1]);
    await pool.query('update users set pt_id=$1 where id=$2', [COACH, U1]);
    await create(U1, { lengthWeeks: 4 });
    await api('put', `/shares/${COACH}`, U1);
    await pool.query('delete from pt_clients where client_id=$1', [U1]);
    await pool.query('update users set pt_id=null where id=$1', [U1]);
    await pool.query('delete from users where id=$1', [COACH]);
    expect((await pool.query('select count(*)::int n from commitment_shares')).rows[0].n).toBe(0);
    expect((await current()).program).not.toBeNull();
  });
});

maybe('existing data is untouched', () => {
  test('food logs, workout logs and goal weight are not read or changed', async () => {
    await pool.query("update users set settings = '{\"goalWeightKg\": 72}'::jsonb where id=$1", [U1]);
    await pool.query("insert into meal_logs(user_id, meal_type, food_name, calories) values ($1,'lunch','Oats',400)", [U1]);
    await pool.query("insert into workout_logs(user_id, workout_type, duration) values ($1,'walk',30)", [U1]);
    await create(U1, { lengthWeeks: 4 });
    await log(U1, '2026-11-09');
    expect((await pool.query('select settings from users where id=$1', [U1])).rows[0].settings).toEqual({ goalWeightKg: 72 });
    expect((await pool.query('select count(*)::int n from meal_logs where user_id=$1', [U1])).rows[0].n).toBe(1);
    expect((await pool.query('select count(*)::int n from workout_logs where user_id=$1', [U1])).rows[0].n).toBe(1);
  });
});
