'use strict';
/**
 * EQA lock, FWC-3 part 2 (class 2: background Postgres writes must be tied to the platform lifetime API).
 * Commit UNCHANGED at the repo root. Base main 57e992d. Do not edit or delete (sha256 in README-lock.md).
 * Rule: lib/activation-events.js enqueue() and lib/vision-diag.js record() hand a still-pending thenable
 * to @vercel/functions waitUntil, synchronously inside the request, and a waitUntil failure never breaks the write or the request.
 * Case names: W-* activation, V-* vision-diag. Cases marked (guard) already pass on 57e992d.
 */
const mockWait = { calls: [], mode: 'record' };
jest.mock('@vercel/functions', () => ({
  waitUntil: (p) => {
    mockWait.calls.push(p);
    if (mockWait.mode === 'throw') throw new Error('waitUntil: no request context');
  },
}));

const jwt = require('jsonwebtoken');
const activation = require('./lib/activation-events');
const diag = require('./lib/vision-diag');

const U1 = '00000000-0000-4000-8000-00000000f3a1';
const U2 = '00000000-0000-4000-8000-00000000f3a2';
const U3 = '00000000-0000-4000-8000-00000000f3a3';
const SECRET = 'fitmunch-dev-secret';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
async function isSettled(p) {
  let done = false;
  Promise.resolve(p).then(() => { done = true; }, () => { done = true; });
  await sleep(30);
  return done;
}
const outcome = (p) => Promise.resolve(p).then(() => 'resolved', () => 'rejected');
const threw = (fn) => { try { fn(); return false; } catch (_) { return true; } };
const isThenable = (p) => !!p && typeof p.then === 'function';

let errLog = [];
let realErr;
const unhandled = [];
const onUnhandled = (e) => { unhandled.push(String(e && e.message || e)); };

beforeAll(() => { process.on('unhandledRejection', onUnhandled); });
afterAll(() => { process.removeListener('unhandledRejection', onUnhandled); });
beforeEach(() => {
  mockWait.calls = []; mockWait.mode = 'record';
  activation.resetActivationForTests();
  diag._resetForTests();
  process.env.JWT_SECRET = SECRET;
  errLog = []; realErr = console.error;
  console.error = (...a) => { errLog.push(a.map(String).join(' ')); };
  unhandled.length = 0;
});
afterEach(() => {
  console.error = realErr;
  activation.resetActivationForTests();
  diag._resetForTests();
});

function activationStub(gate, log) {
  return async (sql, params) => {
    log.push({ sql, params });
    await gate.promise;
    return { rows: [{ created_at: new Date(), due: false }], rowCount: 1 };
  };
}

describe('W: activation-events enqueue() registers the write with waitUntil', () => {
  test('W-1 scheduleActivationEvent calls waitUntil once, synchronously, with a thenable that stays pending until the write ends', async () => {
    const gate = deferred(); const log = [];
    activation.setActivationQueryForTests(activationStub(gate, log));
    activation.scheduleActivationEvent({ userId: U1, eventName: 'trial_started', source: 'eqa' });
    expect(mockWait.calls.length).toBe(1); // before any await: inside the request
    const handed = mockWait.calls[0];
    expect(isThenable(handed)).toBe(true);
    await sleep(40);
    expect(log.length).toBe(1); // the write really started
    expect(await isSettled(handed)).toBe(false); // waitUntil holds the function open while the write is in flight
    gate.resolve();
    expect(await outcome(handed)).toBe('resolved');
    expect(await isSettled(handed)).toBe(true);
  });

  test('W-2 noteAuthenticatedRequest (valid session on /api) registers its day7 check with waitUntil', async () => {
    const gate = deferred(); const log = [];
    activation.setActivationQueryForTests(activationStub(gate, log));
    const token = jwt.sign({ userId: U2 }, SECRET);
    activation.noteAuthenticatedRequest({ method: 'GET', originalUrl: '/api/meals/daily', headers: { authorization: `Bearer ${token}` } });
    expect(mockWait.calls.length).toBe(1);
    expect(isThenable(mockWait.calls[0])).toBe(true);
    await sleep(40);
    expect(log.some((c) => c.sql.includes("'day7_return'"))).toBe(true);
    expect(await isSettled(mockWait.calls[0])).toBe(false);
    gate.resolve();
    expect(await outcome(mockWait.calls[0])).toBe('resolved');
  });

  test('W-3 one waitUntil per scheduled write, and each thenable is its own write', async () => {
    const gate = deferred(); const log = [];
    activation.setActivationQueryForTests(activationStub(gate, log));
    activation.scheduleActivationEvent({ userId: U1, eventName: 'trial_started', source: 'eqa' });
    activation.scheduleActivationEvent({ userId: U3, eventName: 'first_meal_logged', source: 'eqa' });
    expect(mockWait.calls.length).toBe(2);
    expect(mockWait.calls[0]).not.toBe(mockWait.calls[1]);
    gate.resolve();
    expect(await outcome(mockWait.calls[0])).toBe('resolved');
    expect(await outcome(mockWait.calls[1])).toBe('resolved');
    expect(log.length).toBe(2);
  });

  test('W-4 the caller is not delayed: scheduling returns at once while the write is still open', async () => {
    const gate = deferred(); const log = [];
    activation.setActivationQueryForTests(activationStub(gate, log));
    const t0 = Date.now();
    const ret = activation.scheduleActivationEvent({ userId: U1, eventName: 'trial_started', source: 'eqa' });
    expect(ret).toBe(undefined);
    expect(Date.now() - t0).toBeLessThan(50);
    expect(mockWait.calls.length).toBe(1);
    gate.resolve();
    await activation.whenActivationIdle();
  });

  test('W-5 (guard) invalid user id or event name starts no job and registers nothing', async () => {
    const gate = deferred(); const log = [];
    activation.setActivationQueryForTests(activationStub(gate, log));
    activation.scheduleActivationEvent({ userId: 'not-a-uuid', eventName: 'trial_started' });
    activation.scheduleActivationEvent({ userId: U1, eventName: 'made_up_event' });
    activation.noteAuthenticatedRequest({ method: 'GET', originalUrl: '/api/auth/me', headers: {} });
    activation.noteAuthenticatedRequest({ method: 'GET', originalUrl: '/api/auth/me', headers: { authorization: 'Bearer nonsense' } });
    gate.resolve();
    await activation.whenActivationIdle();
    await sleep(20);
    expect(log.length).toBe(0);
    expect(mockWait.calls.length).toBe(0);
  });

  test('W-6 waitUntil throwing: the call does not throw, waitUntil was tried, and the write still runs', async () => {
    mockWait.mode = 'throw';
    const gate = deferred(); const log = [];
    activation.setActivationQueryForTests(activationStub(gate, log));
    expect(threw(() => activation.scheduleActivationEvent({ userId: U1, eventName: 'trial_started', source: 'eqa' }))).toBe(false);
    expect(mockWait.calls.length).toBe(1);
    gate.resolve();
    await activation.whenActivationIdle();
    expect(log.length).toBe(1);
  });

  test('W-7 waitUntil throwing on the session path: request note does not throw, write still runs', async () => {
    mockWait.mode = 'throw';
    const gate = deferred(); const log = [];
    activation.setActivationQueryForTests(activationStub(gate, log));
    const token = jwt.sign({ userId: U2 }, SECRET);
    expect(threw(() => activation.noteAuthenticatedRequest({ method: 'GET', originalUrl: '/api/auth/me', headers: { authorization: `Bearer ${token}` } }))).toBe(false);
    expect(mockWait.calls.length).toBe(1);
    gate.resolve();
    await activation.whenActivationIdle();
    expect(log.some((c) => c.sql.includes("'day7_return'"))).toBe(true);
  });

  test('W-8 a failing write: the thenable given to waitUntil resolves (never rejects), nothing unhandled, log has the code only', async () => {
    activation.setActivationQueryForTests(async () => {
      throw Object.assign(new Error('connect postgres://u:TOPSECRET@host/db failed'), { code: 'ECONNRESET' });
    });
    activation.scheduleActivationEvent({ userId: U1, eventName: 'trial_started', source: 'eqa' });
    expect(mockWait.calls.length).toBe(1);
    expect(await outcome(mockWait.calls[0])).toBe('resolved');
    await sleep(20);
    expect(unhandled).toEqual([]);
    const joined = errLog.join('\n');
    expect(joined).toContain('[activation] write failed');
    expect(joined).toContain('ECONNRESET');
    expect(joined).not.toContain('TOPSECRET');
  });

  test('W-9 a reset while a job is queued still resolves the thenable (no hung waitUntil)', async () => {
    const gate = deferred(); const log = [];
    activation.setActivationQueryForTests(activationStub(gate, log));
    activation.scheduleActivationEvent({ userId: U1, eventName: 'trial_started', source: 'eqa' });
    expect(mockWait.calls.length).toBe(1);
    activation.resetActivationForTests();
    expect(await outcome(mockWait.calls[0])).toBe('resolved');
    gate.resolve();
  });
});

const ATTEMPT = { provider: 'eqa_provider', status: 503, errorClass: 'eqa_timeout', durationMs: 1200, at: 1700000000000 };

function diagStub(gate, log) {
  return async (sql, params) => {
    log.push({ sql, params });
    await gate.promise;
    return { rows: [], rowCount: 0 };
  };
}

describe('V: vision-diag record() registers its persist chain with waitUntil', () => {
  test('V-1 record() calls waitUntil once, synchronously, with a thenable that stays pending until the persist ends', async () => {
    const gate = deferred(); const log = [];
    diag._setQueryForTests(diagStub(gate, log));
    diag.record(ATTEMPT);
    expect(mockWait.calls.length).toBe(1);
    const handed = mockWait.calls[0];
    expect(isThenable(handed)).toBe(true);
    await sleep(40);
    expect(log.length).toBeGreaterThan(0); // persist started
    expect(await isSettled(handed)).toBe(false);
    gate.resolve();
    expect(await outcome(handed)).toBe('resolved');
    expect(log.some((c) => /vision_diag/i.test(c.sql))).toBe(true);
  });

  test('V-2 the in-memory record is kept at once and the caller is not delayed', async () => {
    const gate = deferred(); const log = [];
    diag._setQueryForTests(diagStub(gate, log));
    const t0 = Date.now();
    const ret = diag.record(ATTEMPT);
    expect(ret).toBe(undefined);
    expect(Date.now() - t0).toBeLessThan(50);
    expect(diag._attemptsForTests().length).toBe(1);
    expect(mockWait.calls.length).toBe(1);
    gate.resolve();
    await diag.flush();
  });

  test('V-3 two records give two registrations, and the second only settles after the first persist ran', async () => {
    const gate = deferred(); const log = [];
    diag._setQueryForTests(diagStub(gate, log));
    diag.record(ATTEMPT);
    diag.record({ ...ATTEMPT, at: ATTEMPT.at + 1, errorClass: 'eqa_other' });
    expect(mockWait.calls.length).toBe(2);
    expect(await isSettled(mockWait.calls[1])).toBe(false);
    gate.resolve();
    expect(await outcome(mockWait.calls[1])).toBe('resolved');
    const upserts = log.filter((c) => /INSERT|UPDATE/i.test(c.sql) && !/CREATE/i.test(c.sql));
    expect(upserts.length).toBeGreaterThan(1);
  });

  test('V-4 (guard) an unusable attempt, or persistence off, registers nothing', async () => {
    diag.record({ provider: '', errorClass: '' });
    diag.record(null);
    expect(mockWait.calls.length).toBe(0);
    diag._setQueryForTests(null); // no override and JEST_WORKER_ID set: allowPersist() is false
    diag.record(ATTEMPT);
    expect(diag._attemptsForTests().length).toBe(1);
    expect(mockWait.calls.length).toBe(0);
  });

  test('V-5 waitUntil throwing: record() does not throw, waitUntil was tried, memory kept, persist still runs', async () => {
    mockWait.mode = 'throw';
    const gate = deferred(); const log = [];
    diag._setQueryForTests(diagStub(gate, log));
    expect(threw(() => diag.record(ATTEMPT))).toBe(false);
    expect(mockWait.calls.length).toBe(1);
    expect(diag._attemptsForTests().length).toBe(1);
    gate.resolve();
    await diag.flush();
    expect(log.length).toBeGreaterThan(0);
  });

  test('V-6 a failing persist: the thenable resolves (never rejects), nothing unhandled, log has the code only', async () => {
    diag._setQueryForTests(async () => {
      throw Object.assign(new Error('connect postgres://u:TOPSECRET@host/db failed'), { code: 'ECONNRESET' });
    });
    diag.record(ATTEMPT);
    expect(mockWait.calls.length).toBe(1);
    expect(await outcome(mockWait.calls[0])).toBe('resolved');
    await sleep(20);
    expect(unhandled).toEqual([]);
    const joined = errLog.join('\n');
    expect(joined).toContain('[vision-diag] persist failed');
    expect(joined).toContain('ECONNRESET');
    expect(joined).not.toContain('TOPSECRET');
  });

  test('V-7 a failed first persist does not break the chain: a later record still registers and persists', async () => {
    let n = 0; const log = [];
    diag._setQueryForTests(async (sql, params) => {
      n += 1; log.push({ sql, params });
      if (n === 1) throw Object.assign(new Error('x'), { code: 'ECONNRESET' });
      return { rows: [], rowCount: 0 };
    });
    diag.record(ATTEMPT);
    await outcome(mockWait.calls[0]);
    diag.record({ ...ATTEMPT, at: ATTEMPT.at + 5 });
    expect(mockWait.calls.length).toBe(2);
    expect(await outcome(mockWait.calls[1])).toBe('resolved');
    expect(log.length).toBeGreaterThan(1);
  });
});

describe('X: neighbours stay as they are', () => {
  const fs = require('fs');
  const path = require('path');
  test('X-1 lib/funnel-events.js does not use waitUntil in this round (out of scope)', () => {
    const src = fs.readFileSync(path.join(__dirname, 'lib/funnel-events.js'), 'utf8');
    expect(src).not.toMatch(/waitUntil/);
  });
  test('X-2 (guard) activation-events keeps setImmediate, the pending set and its error log', () => {
    const src = fs.readFileSync(path.join(__dirname, 'lib/activation-events.js'), 'utf8');
    expect(src).toMatch(/setImmediate\(/);
    expect(src).toMatch(/pending\.add\(/);
    expect(src).toContain("'[activation] write failed'");
  });
  test('X-3 (guard) vision-diag keeps its persist error log and the in-memory append', () => {
    const src = fs.readFileSync(path.join(__dirname, 'lib/vision-diag.js'), 'utf8');
    expect(src).toContain("'[vision-diag] persist failed'");
    expect(src).toMatch(/memory\.push\(safe\)/);
  });
  test('X-4 @vercel/functions stays a declared dependency at the same range', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    expect(pkg.dependencies['@vercel/functions']).toBe('^3.9.11');
    expect(pkg.dependencies.pg).toBe('^8.16.3');
  });
});
