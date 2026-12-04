'use strict';
/**
 * EQA lock, FM-01 r5a (shared AI allowance, atomic cap). Static and override rows. No database.
 * Locked by Elite QA, Sat 5 Dec 2026 AEDT. Commit this file unchanged at the repo root. Do not edit or delete.
 * Rows: E-06, E-11, E-12, E-23, E-24 (library shapes), N1, N2, N3 (override), A2/A3 (7-caller parity), "no transaction across a provider call" (static half).
 * Real-Postgres rows are in test_eqa_fm01_r5a_pg.js.
 * Base: armctay85/FitMunch main 57e992d4d2965cabacf4098afcbfb43d1cecb579. Tolerates FWC-3's ssl edit of the getPool() Pool block (nothing here reads that block).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const LIB = path.join(ROOT, 'lib', 'ai-usage.js');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const norm = (s) => String(s).replace(/\s+/g, ' ').trim();

// Text of a top-level `function NAME(` or `async function NAME(` up to its closing brace at column 0.
function fnSource(src, name) {
  const re = new RegExp('^(async )?function ' + name + '\\(', 'm');
  const m = re.exec(src);
  if (!m) return null;
  const end = src.indexOf('\n}\n', m.index);
  return end < 0 ? null : src.slice(m.index, end + 2);
}

const usage = require('./lib/ai-usage.js');

const ENV_KEYS = ['AI_FREE_MONTHLY_LIMIT', 'SMOKE_ACCOUNT_IDS', 'SMOKE_DAILY_AI_CAP'];
let savedEnv = {};
beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  process.env.AI_FREE_MONTHLY_LIMIT = '10';
  process.env.SMOKE_ACCOUNT_IDS = 'eqa-smoke-1';
  process.env.SMOKE_DAILY_AI_CAP = '3';
});
afterEach(() => {
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
  usage._setQueryForTests(null);
});

// An override WITHOUT connect, the form every existing _setQueryForTests file uses.
function recorder({ used = 0, smokeCount = 1, failOn = null } = {}) {
  const calls = [];
  const fn = async (sql, params) => {
    const s = norm(sql);
    calls.push({ sql: s, params: params || [] });
    if (failOn && failOn.test(s)) throw new Error('eqa forced failure');
    if (/^SELECT COALESCE\(SUM\(count\),0\)/.test(s)) return { rows: [{ total: used }] };
    if (/^SELECT COALESCE\(count,0\)::int AS total/.test(s)) return { rows: [{ total: smokeCount }] };
    if (/RETURNING count/.test(s)) return { rows: [{ count: smokeCount }] };
    return { rows: [] };
  };
  return { fn, calls };
}
const noPrune = (calls) => calls.filter((c) => !/^DELETE FROM ai_usage_monthly WHERE month LIKE 'day:%'/.test(c.sql));

const DDL = 'CREATE TABLE IF NOT EXISTS ai_usage_monthly ( user_id TEXT NOT NULL, month TEXT NOT NULL, feature TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (user_id, month, feature) )';
const SUM = 'SELECT COALESCE(SUM(count),0)::int AS total FROM ai_usage_monthly WHERE user_id=$1 AND month=$2';
const INC = 'INSERT INTO ai_usage_monthly (user_id, month, feature, count, updated_at) VALUES ($1,$2,$3,1,now()) ON CONFLICT (user_id, month, feature) DO UPDATE SET count = ai_usage_monthly.count + 1, updated_at = now()';
const SMOKE_INC = INC + ' WHERE ai_usage_monthly.count < $4 RETURNING count';

describe('EQA FM-01 r5a static and override locks', () => {
  // ---------- E-23 removed-function check ----------
  test('R5A-S01 E-23: every export on main 57e992d is still exported with the same type', () => {
    const MAIN = {
      _endPoolForTests: 'function', monthKey: 'function', sydneyDay: 'function', dayKey: 'function', isSmokeAccount: 'function',
      smokeAccountIds: 'function', smokeUsedToday: 'function', pruneDailyRows: 'function', refundSmokeCall: 'function',
      refundAiCall: 'function', refundSmokeOnFailure: 'function', smokeDailyCap: 'function', recordTokens: 'function',
      _setQueryForTests: 'function', endPoolForTests: 'function', freeMonthlyLimit: 'function', USAGE_UNAVAILABLE_ERROR: 'string',
      sendUsageUnavailable: 'function', getUsed: 'function', increment: 'function', checkAndConsume: 'function',
    };
    const got = {};
    for (const k of Object.keys(MAIN)) got[k] = typeof usage[k];
    expect(got).toEqual(MAIN);
    const src = fs.readFileSync(LIB, 'utf8');
    const internal = ['getPool', 'ensureTable', 'consumeSmokeCall', 'addCount'].filter((n) => !fnSource(src, n));
    expect(internal).toEqual([]);
  });

  test('R5A-S02 design v2 s5: allowanceLockKey, withAllowanceTx and allowanceSnapshot are exported functions', () => {
    expect([typeof usage.allowanceLockKey, typeof usage.withAllowanceTx, typeof usage.allowanceSnapshot])
      .toEqual(['function', 'function', 'function']);
  });

  // ---------- N2 one lock key ----------
  test('R5A-S03 N2: allowanceLockKey(userId) is userId + ":" + the UTC monthKey', () => {
    expect(typeof usage.allowanceLockKey).toBe('function');
    const m = usage.monthKey();
    expect(usage.allowanceLockKey('u-1')).toBe('u-1:' + m);
    expect(usage.allowanceLockKey(42)).toBe('42:' + m);
    expect(usage.allowanceLockKey('guest:203.0.113.7')).toBe('guest:203.0.113.7:' + m);
  });

  test('R5A-S04 N2 + no tx across a provider call (static): one advisory lock call, keyed only by allowanceLockKey; no caller opens it', () => {
    const src = fs.readFileSync(LIB, 'utf8');
    const lockCalls = src.match(/pg_advisory(_xact)?_lock/g) || [];
    expect(lockCalls.length).toBe(1);
    expect((src.match(/hashtextextended/g) || []).length).toBe(1);
    const keyFn = fnSource(src, 'allowanceLockKey');
    expect(typeof keyFn).toBe('string');
    // No second key builder: outside allowanceLockKey, nothing glues ':' to monthKey().
    const rest = src.replace(keyFn || '', '');
    const second = rest.match(/['"`]:['"`]\s*\+\s*monthKey\(|:\$\{\s*monthKey\(|monthKey\(\)\s*\+\s*['"`]:/g) || [];
    expect(second).toEqual([]);
    // The lock call is fed by allowanceLockKey(...) inside withAllowanceTx.
    const tx = fnSource(src, 'withAllowanceTx') || '';
    expect(/pg_advisory_xact_lock\(hashtextextended\(\$1,\s*0\)\)/.test(tx)).toBe(true);
    expect(/allowanceLockKey\(/.test(tx)).toBe(true);
    // r5a does not wire callers: no caller takes the lock or opens the allowance transaction around a provider call.
    const callers = ['api_server.js', 'meal-planner.js', 'receipt-scanner.js', path.join('lib', 'ai-client.js')];
    const hits = callers.filter((f) => /withAllowanceTx|pg_advisory|hashtextextended/.test(read(f)));
    expect(hits).toEqual([]);
  });

  // ---------- N1 no-connect fallback: same SQL as today ----------
  test('R5A-S05 N1: override without connect runs the legacy SQL sequence exactly, no BEGIN, no lock', async () => {
    const m = usage.monthKey();
    const cases = [
      { ctx: { userId: 'u-a', tier: 'free', feature: 'chat' }, used: 5, env: {}, want: [[DDL, []], [SUM, ['u-a', m]], [INC, ['u-a', m, 'chat']]] },
      { ctx: { userId: 'u-a', tier: 'free', feature: 'chat' }, used: 10, env: {}, want: [[DDL, []], [SUM, ['u-a', m]]] },
      { ctx: { userId: 'u-a', tier: 'pro', feature: 'insight' }, used: 0, env: {}, want: [[DDL, []], [INC, ['u-a', m, 'insight']]] },
      { ctx: { userId: 'u-a', tier: 'free', feature: 'chat' }, used: 0, env: { AI_FREE_MONTHLY_LIMIT: '0' }, want: [[DDL, []], [SUM, ['u-a', m]]] },
      { ctx: { userId: 'eqa-smoke-1', tier: 'free', feature: 'chat' }, used: 0, env: {}, want: [[DDL, []], [SMOKE_INC, ['eqa-smoke-1', usage.dayKey(), 'smoke_calls', 3]]] },
    ];
    const got = [];
    for (const c of cases) {
      Object.assign(process.env, c.env);
      const r = recorder({ used: c.used });
      usage._setQueryForTests(r.fn);
      await usage.checkAndConsume(c.ctx);
      await new Promise((res) => setTimeout(res, 20));
      got.push(noPrune(r.calls).map((x) => [x.sql, x.params]));
      process.env.AI_FREE_MONTHLY_LIMIT = '10';
    }
    expect(got).toEqual(cases.map((c) => c.want));
    expect(got.flat().filter(([s]) => /^BEGIN|^COMMIT|^ROLLBACK|pg_advisory/.test(s))).toEqual([]);
  });

  // ---------- A3 return-shape parity (override path) ----------
  test('R5A-S06 A3: checkAndConsume return shapes on every branch equal main 57e992d (override path)', async () => {
    const day = usage.dayKey();
    const run = async (ctx, opts, env = {}) => {
      Object.assign(process.env, env);
      const r = recorder(opts);
      usage._setQueryForTests(r.fn);
      const out = await usage.checkAndConsume(ctx);
      process.env.AI_FREE_MONTHLY_LIMIT = '10'; process.env.SMOKE_DAILY_AI_CAP = '3';
      return out;
    };
    const F = { userId: 'u-a', tier: 'free', feature: 'chat' };
    const got = {
      freeUnder: await run(F, { used: 7 }),
      freeAt9: await run(F, { used: 9 }),
      freeAtCap: await run(F, { used: 10 }),
      freeOver: await run(F, { used: 12 }),
      limit0: await run(F, { used: 3 }, { AI_FREE_MONTHLY_LIMIT: '0' }),
      readFail: await run(F, { failOn: /^SELECT/ }),
      writeFail: await run(F, { used: 4, failOn: /^INSERT/ }),
      paid: await run({ userId: 'u-a', tier: 'pro', feature: 'chat' }, {}),
      paidWriteFail: await run({ userId: 'u-a', tier: 'pro', feature: 'chat' }, { failOn: /^INSERT/ }),
      noUser: await run({ userId: '', tier: 'free', feature: 'chat' }, {}),
      smokeOk: await run({ userId: 'eqa-smoke-1', tier: 'free', feature: 'chat' }, { smokeCount: 2 }),
      smokeCap: await run({ userId: 'eqa-smoke-1', tier: 'free', feature: 'chat' }, { smokeCount: NaN }),
      smoke0: await run({ userId: 'eqa-smoke-1', tier: 'free', feature: 'chat' }, {}, { SMOKE_DAILY_AI_CAP: '0' }),
      smokeDown: await run({ userId: 'eqa-smoke-1', tier: 'free', feature: 'chat' }, { failOn: /^INSERT/ }),
    };
    expect(got).toEqual({
      freeUnder: { allowed: true, remaining: 2 },
      freeAt9: { allowed: true, remaining: 0 },
      freeAtCap: { allowed: false, limit: 10, used: 10, upgrade: true },
      freeOver: { allowed: false, limit: 10, used: 12, upgrade: true },
      limit0: { allowed: false, limit: 0, used: 3, upgrade: true },
      readFail: { allowed: false, unavailable: true, limit: 10, used: null, upgrade: false },
      writeFail: { allowed: false, unavailable: true, limit: 10, used: 4, upgrade: false },
      paid: { allowed: true, remaining: null },
      paidWriteFail: { allowed: true, remaining: null },
      noUser: { allowed: true, remaining: null },
      smokeOk: { allowed: true, remaining: 1, smoke: true, userId: 'eqa-smoke-1', day },
      smokeCap: { allowed: false, limit: 3, used: 3, upgrade: false, smoke: true },
      smoke0: { allowed: false, limit: 0, used: 0, upgrade: false, smoke: true },
      smokeDown: { allowed: false, limit: 3, used: null, upgrade: false, smoke: true, unavailable: true },
    });
  });

  // ---------- N3 + E-24 snapshot (override path) ----------
  test('R5A-S07 N3: allowanceSnapshot per tier (override path): free all-feature SUM, paid no read, smoke daily count, limit 0', async () => {
    expect(typeof usage.allowanceSnapshot).toBe('function');
    const m = usage.monthKey();
    let r = recorder({ used: 7 }); usage._setQueryForTests(r.fn);
    const free = await usage.allowanceSnapshot('u-a', 'free');
    expect([free.used, free.limit, free.remaining, !!free.unavailable]).toEqual([7, 10, 3, false]);
    expect(r.calls.filter((c) => c.sql === SUM).map((c) => c.params)).toEqual([['u-a', m]]);
    expect(r.calls.filter((c) => /^(INSERT|UPDATE|DELETE)/.test(c.sql))).toEqual([]);

    r = recorder({ used: 99 }); usage._setQueryForTests(r.fn);
    const paid = await usage.allowanceSnapshot('u-a', 'pro');
    expect([paid.remaining, !!paid.unavailable]).toEqual([null, false]);
    expect(r.calls.filter((c) => /^(SELECT|INSERT|UPDATE|DELETE)/.test(c.sql))).toEqual([]);

    r = recorder({ smokeCount: 2 }); usage._setQueryForTests(r.fn);
    const smoke = await usage.allowanceSnapshot('eqa-smoke-1', 'free');
    expect([smoke.used, smoke.limit, smoke.remaining, smoke.smoke, !!smoke.unavailable]).toEqual([2, 3, 1, true, false]);
    expect(r.calls.filter((c) => /^(INSERT|UPDATE|DELETE)/.test(c.sql))).toEqual([]);

    process.env.AI_FREE_MONTHLY_LIMIT = '0';
    r = recorder({ used: 4 }); usage._setQueryForTests(r.fn);
    const zero = await usage.allowanceSnapshot('u-a', 'free');
    expect([zero.limit, zero.remaining, !!zero.unavailable]).toEqual([0, 0, false]);
  });

  test('R5A-S08 E-24: allowanceSnapshot on a ledger read error resolves an unavailable shape (no throw, no number remaining)', async () => {
    expect(typeof usage.allowanceSnapshot).toBe('function');
    for (const [uid, tier] of [['u-a', 'free'], ['eqa-smoke-1', 'free']]) {
      const r = recorder({ failOn: /^SELECT/ }); usage._setQueryForTests(r.fn);
      let snap; let threw = null;
      try { snap = await usage.allowanceSnapshot(uid, tier); } catch (e) { threw = e.message; }
      expect(threw).toBe(null);
      expect(snap && snap.unavailable).toBe(true);
      expect(typeof (snap && snap.remaining)).not.toBe('number');
    }
  });

  // ---------- E-06 / E-12 untouched functions ----------
  test('R5A-S09 E-06/E-12: refundAiCall, refundSmokeCall, refundSmokeOnFailure, consumeSmokeCall, smokeUsedToday source unchanged from main', () => {
    const src = fs.readFileSync(LIB, 'utf8');
    const got = {};
    for (const n of Object.keys(PINS)) { const s = fnSource(src, n); got[n] = s ? sha(s) : null; }
    expect(got).toEqual(PINS);
  });

  // ---------- A2 7-caller parity (static) ----------
  test('R5A-S10 A2: the 7 checkAndConsume call sites are unchanged (r5a edits no caller)', () => {
    const files = ['api_server.js', 'meal-planner.js', 'receipt-scanner.js'];
    const got = [];
    for (const f of files) {
      const src = read(f);
      const re = /aiUsage\.checkAndConsume\(\s*\{([\s\S]*?)\}\s*\)/g;
      let m;
      while ((m = re.exec(src))) got.push(f + ' ' + norm(m[1]).replace(/,\s*$/, ''));
    }
    expect(got).toEqual(CALL_SITES);
  });

  // ---------- E-11 existing tests untouched ----------
  test('R5A-S11 E-11: the _setQueryForTests and AI-usage test files are byte-identical to main and every main testMatch entry is kept', () => {
    const got = {};
    for (const f of Object.keys(TEST_PINS)) got[f] = fs.existsSync(path.join(ROOT, f)) ? sha(read(f)) : null;
    expect(got).toEqual(TEST_PINS);
    const tm = new Set(require('./jest.config.js').testMatch);
    expect(MAIN_TESTMATCH_REQUIRED.filter((p) => !tm.has(p))).toEqual([]);
  });
});

const PINS = {
  "refundAiCall": "ac6119ff764123f27d467c46fd93722946bb2981e43c7f20dbaae03159d35bdb",
  "refundSmokeCall": "ad571ba9381f9ccaddc471515382faffc84bf72ae2ee55917ad081332f2a237e",
  "refundSmokeOnFailure": "4a156d918af1b4862c529a1cb0e95f2d0b296620434e0db282a8b22491362eac",
  "consumeSmokeCall": "02667dd9d75e5797cfbb4c8e4127d5ba66de40e6022f9d3749a54e2a2f06498a",
  "smokeUsedToday": "a6f61b5d88758281797675580ab2b25233b1cfcfe8d0ef32d8a4824e8a5418d8"
};
const CALL_SITES = [
  "api_server.js userId: String(req.user.userId), tier, feature: 'insight'",
  "api_server.js userId: String(req.user.userId), tier, feature: 'chat'",
  "api_server.js userId: String(req.user.userId), tier, feature: 'workout_plan'",
  "api_server.js userId: String(req.user.userId), tier, feature: 'weekly_review'",
  "meal-planner.js userId: String(req.user.userId), tier, feature: 'meal_plan'",
  "receipt-scanner.js userId: String(req.user.userId), tier, feature: 'receipt_scan'",
  "receipt-scanner.js userId: guestId, tier: 'free', feature: 'receipt_scan'"
];
const TEST_PINS = {
  "test_ai_tokens.js": "8fcdadaf0b7bc0364b123f525a40d57a29bc648af29d494b1c70740794180c49",
  "test_smoke_exempt_routes.js": "36eae70a43c22881815f6b1af014cefaf871905316a8f9899542fef91d337388",
  "test_ai_client.js": "b9233f3d707c9a50e3da24f55b22f5c32f5fd119cd6e051c45a17ad0bb48392f",
  "test_eqa_round_a.js": "5ae7ad258bded6c6ebdc3202597c40bec25f7cf17fbf2e532d36a7333f38e2be",
  "test_eqa_round_a_timeout.js": "1db64259a58f347d27b3e66fb9f93e62f2a9c06685e286d63da54455b318be39",
  "eqa_round_a_support.js": "54079df29fb2b26ece4605040ba4e5702759d518bf945d708a650cb5a3adb5fa",
  "test_ai_credit_check.js": "e864c92a85a4b9623ce333ec7c9effaefdffb59d635c3f863659ae9e0425749a",
  "test_server_ai.js": "94ffdf5cc5834515f420ab444cc2ae66f69b2a397b83838b3eb1752f49252159"
};
const MAIN_TESTMATCH_REQUIRED = [
  '**/test_ai_tokens.js', '**/test_smoke_exempt_routes.js', '**/test_ai_client.js', '**/test_eqa_round_a.js',
  '**/test_eqa_round_a_timeout.js', '**/test_ai_credit_check.js', '**/test_server_ai.js', '**/test_jest_testmatch_guard.js',
];
