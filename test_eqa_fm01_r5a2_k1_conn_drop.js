'use strict';
/**
 * EQA lock K1, FM-01 r5a-2 (class widening after PR 261 M1). ISSUED Sat 5 Dec 2026 AEDT by Elite QA. Commit unchanged at the repo root; never edit or delete.
 * A Postgres backend that dies while checkAndConsume holds its transaction client must not crash Node
 * (an unhandled 'error' on a checked-out pg client), must not charge, and the pool must recover.
 * Same class as EQA #142 S2 (server/storage.js inProfileTx). Runs the scenario in a child process so a crash is a red, not a dead worker.
 * R5A2-K1b (static, no database) pins the same pattern as inProfileTx: an 'error' listener on the checked-out client and
 * release(broken) so a client whose ROLLBACK failed is destroyed, never pooled. pg-pool 3.11 already drops a dead
 * (non-queryable) client, so K1b guards the pattern, not a crash seen today.
 */
process.env.DATABASE_SSL = '0';
const URL = process.env.TEST_DATABASE_URL;
if (!URL && process.env.CI) throw new Error('test_eqa_fm01_r5a2_k1_conn_drop: TEST_DATABASE_URL is required in CI');
if (URL && /neon|supabase|amazonaws|vercel|railway|rlwy|fitmunch\.com/i.test(URL)) throw new Error('TEST_DATABASE_URL looks like a real database');
const maybe = URL ? describe : describe.skip;
const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

function fnSource(src, name) {
  const m = new RegExp('^(async )?function ' + name + '\\(', 'm').exec(src);
  if (!m) return null;
  const end = src.indexOf('\n}\n', m.index);
  return end < 0 ? null : src.slice(m.index, end + 2);
}

describe('EQA FM-01 r5a-2 K1b: withAllowanceTx client error handling (static)', () => {
  test('R5A2-K1b: error listener on the checked-out client and release(broken) in withAllowanceTx', () => {
    const src = fs.readFileSync(path.join(__dirname, 'lib', 'ai-usage.js'), 'utf8');
    const tx = fnSource(src, 'withAllowanceTx') || '';
    expect({
      listener: /client\.on\(\s*['"]error['"]/.test(tx),
      releaseWithArg: /client\.release\(\s*[^)\s]/.test(tx),
      bareRelease: /client\.release\(\s*\)/.test(tx),
    }).toEqual({ listener: true, releaseWithArg: true, bareRelease: false });
  });
});

const CHILD = `
process.env.DATABASE_SSL='0'; process.env.DATABASE_URL=process.env.TEST_DATABASE_URL; process.env.AI_FREE_MONTHLY_LIMIT='10';
const { Pool } = require('pg'); const u = require('./lib/ai-usage.js');
const admin = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const user = 'eqa-r5a-k1-' + process.pid + '-' + Date.now().toString(36);
  await u.checkAndConsume({ userId: user + '-warm', tier: 'pro', feature: 'chat' });
  await admin.query("INSERT INTO ai_usage_monthly (user_id,month,feature,count) VALUES ($1,$2,'chat',3)", [user, u.monthKey()]);
  const h = await admin.connect();
  await h.query('BEGIN');
  await h.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [user + ':' + u.monthKey()]);
  await h.query("SELECT 1 FROM ai_usage_monthly WHERE user_id=$1 AND feature='chat' FOR UPDATE", [user]);
  const hp = (await h.query('SELECT pg_backend_pid() p')).rows[0].p;
  const call = u.checkAndConsume({ userId: user, tier: 'free', feature: 'chat' }).then((v) => ({ v }), (e) => ({ threw: e.message }));
  await sleep(400);
  const killed = (await admin.query("SELECT count(pg_terminate_backend(pid))::int n FROM pg_stat_activity WHERE datname=current_database() AND state='active' AND wait_event_type='Lock' AND pid<>$1 AND pid<>pg_backend_pid()", [hp])).rows[0].n;
  const r = await call;
  await h.query('COMMIT'); h.release();
  const ledger = (await admin.query('SELECT COALESCE(SUM(count),0)::int n FROM ai_usage_monthly WHERE user_id=$1', [user])).rows[0].n;
  const next = await u.checkAndConsume({ userId: user, tier: 'free', feature: 'chat' });
  await admin.query('DELETE FROM ai_usage_monthly WHERE user_id LIKE $1', [user + '%']);
  process.stdout.write('K1RESULT ' + JSON.stringify({ killed, call: r, ledgerAfterKill: ledger, nextCall: next }) + '\\n');
  await admin.end(); await u.endPoolForTests();
})().catch((e) => { process.stdout.write('K1ERROR ' + e.message + '\\n'); process.exit(3); });
`;

maybe('EQA FM-01 r5a-2 K1: backend lost inside the allowance transaction', () => {
  test('R5A2-K1: no process crash, unavailable shape, no charge, next call works', () => {
    const r = spawnSync(process.execPath, ['-e', CHILD], { cwd: path.resolve(__dirname), env: process.env, encoding: 'utf8', timeout: 25000 });
    const line = (r.stdout || '').split('\n').find((l) => l.startsWith('K1RESULT '));
    const got = line ? JSON.parse(line.slice(9)) : null;
    expect({ exit: r.status, crashed: /Unhandled 'error' event|Connection terminated unexpectedly/.test(r.stderr || '') && !line })
      .toEqual({ exit: 0, crashed: false });
    expect(got && {
      killed: got.killed, allowed: got.call.v && got.call.v.allowed, unavailable: got.call.v && got.call.v.unavailable,
      threw: got.call.threw || null, ledger: got.ledgerAfterKill, next: got.nextCall,
    }).toEqual({ killed: 1, allowed: false, unavailable: true, threw: null, ledger: 3, next: { allowed: true, remaining: 6 } });
  }, 30000);
});
