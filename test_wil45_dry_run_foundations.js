/** WIL-45 (FitMunch half): S-2 raw-tag fix, coach brief opt-out setter, shared dry-run sink. */
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://test:test@localhost:5432/test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';

const USER_ID = '3f1c2b9a-7d4e-4a55-9b1e-0c6f2d8a4e71';

const db = { lists: [], users: {}, updates: [] };

function fakeQuery(sql, params) {
  if (/FROM shopping_lists/.test(sql)) {
    if (/WHERE id = \$1/.test(sql)) return Promise.resolve({ rows: db.lists.filter((l) => String(l.id) === String(params[0]) && l.user_id === params[1]) });
    return Promise.resolve({ rows: db.lists.filter((l) => l.user_id === params[0]) });
  }
  if (/^\s*SELECT settings FROM users/.test(sql)) {
    const u = db.users[params[0]];
    return Promise.resolve({ rows: u ? [{ settings: u.settings }] : [] });
  }
  if (/^\s*UPDATE users SET settings/.test(sql)) {
    const u = db.users[params[0]];
    db.updates.push({ sql, params });
    if (!u) return Promise.resolve({ rows: [] });
    // Emulates the single atomic merge: canonical key set, both legacy aliases cleared.
    const base = u.settings && typeof u.settings === 'object' && !Array.isArray(u.settings) ? { ...u.settings } : {};
    delete base.coach_brief_opt_out;
    base.coachBriefOptOut = params[1];
    if (base.email && typeof base.email === 'object' && !Array.isArray(base.email)) {
      base.email = { ...base.email };
      delete base.email.coachBriefOptOut;
    }
    u.settings = base;
    return Promise.resolve({ rows: [{ id: params[0] }] });
  }
  return Promise.resolve({ rows: [] });
}

jest.mock('pg', () => ({
  Pool: class {
    query(sql, params) { return fakeQuery(sql, params); }
    on() { return this; }
    end() { return Promise.resolve(); }
  },
}));
jest.mock('./server/storage.js', () => {
  const actual = jest.requireActual('./server/storage.js');
  return {
    ...actual,
    getUserById: jest.fn(async (id) => ({ id, email: 'me@example.com', subscriptionTier: 'free', settings: { aiDataConsent: true } })),
    getProfile: jest.fn(async () => null),
  };
});

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('./server.js');
const sink = require('./lib/email-dry-run-sink');

const token = jwt.sign({ userId: USER_ID, name: 'Me' }, process.env.JWT_SECRET);
const auth = { Authorization: `Bearer ${token}` };

beforeEach(() => {
  db.lists = [];
  db.users = { [USER_ID]: { settings: { weeklySpendTargetCents: 12000, aiDataConsent: true } } };
  db.updates = [];
  sink.clearDryRunMemoryForTests();
});

describe('S-2 receipt-view names carry no raw tags', () => {
  it('returns a sanitised name for stored raw markup', async () => {
    db.lists.push({
      id: 7, user_id: USER_ID, name: 'Week list', created_at: new Date(),
      items: JSON.stringify([{ name: '<script>alert(1)</script> Oats', qty: '1' }, { name: '<b>Kale</b>   leaves' }]),
    });
    const res = await request(app).get('/api/shopping-list/7/receipt-view').set(auth).expect(200);
    const names = res.body.items.map((i) => i.name);
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) expect(n).not.toMatch(/<[^>]*>|script/i);
    expect(JSON.stringify(res.body)).not.toMatch(/<\/?script|<b>/i);
    expect(names.some((n) => /oats/i.test(n))).toBe(true);
  });
});

describe('GET/PUT /api/coach/brief-preferences', () => {
  it('401 and no-store when unauthenticated', async () => {
    const g = await request(app).get('/api/coach/brief-preferences').expect(401);
    expect(g.headers['cache-control']).toMatch(/no-store/);
    const p = await request(app).put('/api/coach/brief-preferences').send({ coachBriefOptOut: true }).expect(401);
    expect(p.headers['cache-control']).toMatch(/no-store/);
    expect(db.updates).toHaveLength(0);
  });

  it('rejects non-boolean, missing, array and null bodies with 400', async () => {
    for (const body of [{ coachBriefOptOut: 'true' }, { coachBriefOptOut: 1 }, {}, [], { coachBriefOptOut: null }]) {
      const r = await request(app).put('/api/coach/brief-preferences').set(auth).send(body).expect(400);
      expect(r.headers['cache-control']).toMatch(/no-store/);
    }
    await request(app).put('/api/coach/brief-preferences').set(auth).set('Content-Type', 'application/json').send('null').expect(400);
    expect(db.updates).toHaveLength(0);
  });

  it('PUT true persists without touching unrelated keys or global flags', async () => {
    const r = await request(app).put('/api/coach/brief-preferences').set(auth).send({ coachBriefOptOut: true }).expect(200);
    expect(r.body).toEqual({ ok: true, coachBriefOptOut: true, dryRun: true });
    expect(r.headers['cache-control']).toMatch(/no-store/);
    const s = db.users[USER_ID].settings;
    expect(s.weeklySpendTargetCents).toBe(12000);
    expect(s.aiDataConsent).toBe(true);
    expect(s.coachBriefOptOut).toBe(true);
    expect(s.unsubscribed).toBeUndefined();
    expect(db.updates).toHaveLength(1);
    expect(db.updates[0].sql).not.toMatch(/unsubscribed|suppressed|bounced|complained/);
    const g = await request(app).get('/api/coach/brief-preferences').set(auth).expect(200);
    expect(g.body).toEqual({ coachBriefOptOut: true, dryRun: true });
  });

  it('GET honours both legacy aliases', async () => {
    db.users[USER_ID].settings = { coach_brief_opt_out: true };
    expect((await request(app).get('/api/coach/brief-preferences').set(auth).expect(200)).body.coachBriefOptOut).toBe(true);
    db.users[USER_ID].settings = { email: { coachBriefOptOut: true } };
    expect((await request(app).get('/api/coach/brief-preferences').set(auth).expect(200)).body.coachBriefOptOut).toBe(true);
    db.users[USER_ID].settings = {};
    expect((await request(app).get('/api/coach/brief-preferences').set(auth).expect(200)).body.coachBriefOptOut).toBe(false);
  });

  it('PUT false clears the legacy aliases so GET is false', async () => {
    db.users[USER_ID].settings = { coach_brief_opt_out: true, coachBriefOptOut: true, email: { coachBriefOptOut: true, other: 1 }, weeklySpendTargetCents: 5000 };
    await request(app).put('/api/coach/brief-preferences').set(auth).send({ coachBriefOptOut: false }).expect(200);
    const s = db.users[USER_ID].settings;
    expect(s.coach_brief_opt_out).toBeUndefined();
    expect(s.email).toEqual({ other: 1 });
    expect(s.weeklySpendTargetCents).toBe(5000);
    const g = await request(app).get('/api/coach/brief-preferences').set(auth).expect(200);
    expect(g.body).toEqual({ coachBriefOptOut: false, dryRun: true });
  });

  it('401 when the user row is missing', async () => {
    db.users = {};
    await request(app).get('/api/coach/brief-preferences').set(auth).expect(401);
    await request(app).put('/api/coach/brief-preferences').set(auth).send({ coachBriefOptOut: true }).expect(401);
  });

  it('the real SQL is one atomic UPDATE that clears aliases and keeps other keys', () => {
    const { UPDATE_SQL } = require('./lib/coach-brief-prefs');
    expect(UPDATE_SQL).toMatch(/^UPDATE users SET settings/);
    expect(UPDATE_SQL).toMatch(/- 'coach_brief_opt_out'/);
    expect(UPDATE_SQL).toMatch(/\(m\.b -> 'email'\) - 'coachBriefOptOut'/);
    expect(UPDATE_SQL).toMatch(/jsonb_build_object\('coachBriefOptOut', \$2::boolean\)/);
    expect(UPDATE_SQL).not.toMatch(/unsubscribed|suppressed|bounced|complained/);
  });
});

describe('lib/email-dry-run-sink', () => {
  it('maskEmail', () => {
    expect(sink.maskEmail('jo@sample.com.au')).toBe('j***@sample.com.au');
    expect(sink.maskEmail('not an email')).toMatch(/^sha256:[0-9a-f]{16}$/);
    expect(sink.maskEmail(undefined)).toMatch(/^sha256:[0-9a-f]{16}$/);
  });

  it('validateSenderLine', () => {
    expect(sink.validateSenderLine('').reason).toBe('missing_sender');
    expect(sink.validateSenderLine('   ').ok).toBe(false);
    expect(sink.validateSenderLine('Acme Pty Ltd').reason).toBe('banned_entity_wording');
    expect(sink.validateSenderLine('Price 10 inc. GST').reason).toBe('banned_entity_wording');
    expect(sink.validateSenderLine('Price 10 inc GST').reason).toBe('banned_entity_wording');
    const ok = sink.validateSenderLine('  Sample Sender\r\nLine two  ');
    expect(ok.ok).toBe(true);
    expect(ok.value).not.toMatch(/[\r\n]/);
    expect(sink.validateSenderLine('x'.repeat(500)).value).toHaveLength(200);
  });

  it('validateUnsubscribeUrl', () => {
    expect(sink.validateUnsubscribeUrl('https://www.fitmunch.com.au/u/abc').ok).toBe(true);
    expect(sink.validateUnsubscribeUrl('https://example.com/u/abc').ok).toBe(false);
    expect(sink.validateUnsubscribeUrl('http://www.fitmunch.com.au/u').ok).toBe(false);
    expect(sink.validateUnsubscribeUrl('https://www.fitmunch.com.au/u\r\nBcc: x').ok).toBe(false);
    expect(sink.validateUnsubscribeUrl('https://exa mple.com').ok).toBe(false);
    expect(sink.validateUnsubscribeUrl(undefined).ok).toBe(false);
  });

  it('complianceStatus stays locked even when everything validates', () => {
    const s = sink.complianceStatus({ env: { EMAIL_SENDER_LINE: 'Sample Sender' }, unsubscribeUrl: 'https://www.fitmunch.com.au/u' });
    expect(s.senderOk).toBe(true);
    expect(s.unsubscribeOk).toBe(true);
    expect(s.readyForLive).toBe(false);
    expect(s.liveLocked).toBe(true);
    expect(s.note).toMatch(/Dry-run locked/);
    const empty = sink.complianceStatus({ env: {} });
    expect(empty.senderConfigured).toBe(false);
    expect(empty.readyForLive).toBe(false);
  });

  it('toDryRunSinkPayload leaks no raw email, token, URL or body', () => {
    const p = sink.toDryRunSinkPayload({
      kind: 'coach_brief', userId: USER_ID, recipient: 'jo@sample.com.au',
      subject: 'Hello', text: 'Body with https://example.com/u/SECRETTOKEN link', status: 'would_send', reason: 'dry_run',
    });
    const json = JSON.stringify(p);
    expect(json).not.toMatch(/jo@sample|SECRETTOKEN|https:|Body with/);
    expect(json).not.toContain(USER_ID);
    expect(p).toMatchObject({ sink: 'dry_run', dryRun: true, recipient: 'j***@sample.com.au' });
    expect(p.userIdHash).toMatch(/^[0-9a-f]{16}$/);
    expect(p.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(sink.toDryRunSinkPayload({}).userIdHash).toBeNull();
  });

  it('recordDryRunSink persists via a db and reports failure visibly', async () => {
    const calls = [];
    const good = { query: async (sql, params) => { calls.push({ sql, params }); return { rows: [] }; } };
    const r = await sink.recordDryRunSink(good, { kind: 'k', userId: 'u', recipient: 'jo@sample.com.au', subject: 's', text: 't', status: 'would_send' });
    expect(r).toMatchObject({ ok: true, persisted: true });
    expect(calls.some((c) => /CREATE TABLE IF NOT EXISTS email_dry_run_log/.test(c.sql) && /CHECK \(dry_run = TRUE\)/.test(c.sql))).toBe(true);
    const insert = calls.find((c) => /INSERT INTO email_dry_run_log/.test(c.sql));
    expect(JSON.stringify(insert.params)).not.toMatch(/jo@sample/);
    const bad = { query: async () => { throw new Error('boom'); } };
    const f = await sink.recordDryRunSink(bad, { kind: 'k', recipient: 'jo@sample.com.au' });
    expect(f).toMatchObject({ ok: false, persisted: false, error: 'dry_run_sink_persist_failed' });
    expect(f.row.recipient).toBe('j***@sample.com.au');
  });

  it('memory ring is bounded and listDryRunSink is bounded', async () => {
    for (let i = 0; i < sink.MAX_ENTRIES + 25; i += 1) await sink.recordDryRunSink(null, { kind: i % 2 ? 'a' : 'b', recipient: 'x@y.co' });
    expect((await sink.listDryRunSink(null, { limit: 100000 })).length).toBe(200);
    expect((await sink.listDryRunSink(null, { kind: 'a', limit: 5 })).every((r) => r.kind === 'a')).toBe(true);
    let seenLimit;
    const dbq = { query: async (_s, p) => { seenLimit = p[p.length - 1]; return { rows: [] }; } };
    await sink.listDryRunSink(dbq, { limit: 9999 });
    expect(seenLimit).toBe(200);
  });

  it('checkSuppression keeps global and brief-only scopes distinct', () => {
    expect(sink.checkSuppression({ settings: { coachBriefOptOut: true } })).toEqual({
      globalBlocked: false, globalReason: null, coachBriefOptOut: true, coachBriefBlocked: true,
    });
    const g = sink.checkSuppression({ settings: { unsubscribed: true } });
    expect(g.globalBlocked).toBe(true);
    expect(g.coachBriefOptOut).toBe(false);
    expect(g.coachBriefBlocked).toBe(true);
    expect(sink.checkSuppression({ settings: '{"email":{"coachBriefOptOut":true}}' }).coachBriefOptOut).toBe(true);
    expect(sink.checkSuppression(null).coachBriefBlocked).toBe(true);
  });
});

describe('dry run stays hard-locked and hygiene', () => {
  it('DRY_RUN is true in both senders', () => {
    expect(require('./lib/onboarding-emails').DRY_RUN).toBe(true);
    expect(require('./lib/coach-weekly-brief').DRY_RUN).toBe(true);
  });

  const files = ['lib/email-dry-run-sink.js', 'lib/coach-brief-prefs.js'];
  const BAD = new RegExp('[\\u2013\\u2014\\u2018\\u2019\\u201C\\u201D]|pty ltd|inc\\.? gst|woolworths|coles|aldi|grok|gemini|openai|anthropic|claude', 'i');
  it.each(files)('%s has no banned characters or wording', (f) => {
    const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
    const code = src.split('\n').filter((l) => !/validateSenderLine|banned_entity|pty\\\.\?|inc\\\.\?/.test(l)).join('\n');
    expect(code).not.toMatch(BAD);
  });

  it('the sink has no mail, fetch or network imports', () => {
    const src = fs.readFileSync(path.join(__dirname, 'lib/email-dry-run-sink.js'), 'utf8');
    expect(src).not.toMatch(/require\(['"](resend|nodemailer|node-fetch|axios|https?|net)['"]\)|\bfetch\s*\(|\bimport\s/);
  });
});
