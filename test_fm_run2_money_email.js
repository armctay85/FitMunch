/**
 * FitMunch run 2 (money path): customer reply-to default, reworked trial
 * reminder, and the opt-in owner note on each new signup. fetch is mocked, so
 * nothing is sent.
 */
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://test:test@localhost:5432/test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
jest.mock('pg', () => ({
  Pool: class {
    query() { return Promise.resolve({ rows: [] }); }
  },
}));
jest.mock('./server/storage.js', () => {
  const actual = jest.requireActual('./server/storage.js');
  return {
    ...actual,
    getUserByEmail: jest.fn(async () => null),
    createUser: jest.fn(async (email, name) => ({ id: 'u-new', email, name, emailVerified: false })),
    getUserById: jest.fn(async () => null),
  };
});

const express = require('express');
const request = require('supertest');
const emailApi = require('./server/email');
const counters = require('./lib/shared-counters');

const OWNER = 'owner@example.com';
const realFetch = global.fetch;
const realEnv = { ...process.env };
let sent;

function mockFetch() {
  sent = [];
  global.fetch = jest.fn(async (_url, opts) => {
    sent.push(JSON.parse(opts.body));
    return { ok: true, status: 200, json: async () => ({ id: 'msg_x' }) };
  });
}

beforeEach(() => {
  process.env.RESEND_API_KEY = 're_test';
  delete process.env.RESEND_REPLY_TO;
  delete process.env.OWNER_SIGNUP_NOTIFY_ENABLED;
  delete process.env.OWNER_SIGNUP_NOTIFY_TO;
  delete process.env.ALERT_EMAIL_TO;
  mockFetch();
});
afterEach(() => { global.fetch = realFetch; });
afterAll(() => {
  process.env = realEnv;
  counters.resetSharedCountersForTests();
});

describe('F4 reply-to default', () => {
  const base = { to: 'sam@example.com', subject: 's', bodyHtml: '<p>x</p>', bodyText: 'x' };

  test('customer mail replies go to support@ by default, from stays hello@', async () => {
    await emailApi.sendEmail(base);
    expect(sent[0].reply_to).toBe('support@fitmunch.com.au');
    expect(sent[0].from).toMatch(/hello@fitmunch\.com\.au/);
  });

  test('RESEND_REPLY_TO is used when it is one valid address outside the own domain', async () => {
    process.env.RESEND_REPLY_TO = 'help@example.com';
    await emailApi.sendEmail(base);
    expect(sent[0].reply_to).toBe('help@example.com');
  });

  test('support@fitmunch.com.au is the only own-domain address allowed', () => {
    expect(emailApi.singleReplyTo('support@fitmunch.com.au')).toBe('support@fitmunch.com.au');
    expect(emailApi.singleReplyTo('help@fitmunch.com.au')).toBe('');
    expect(emailApi.singleReplyTo('x@mail.fitmunch.com.au')).toBe('');
  });

  test('strict single address: lists, display names, missing tld and odd shapes are refused', () => {
    for (const bad of ['a@x.com, b@x.com', 'a@x.com;b@x.com', 'Ada <a@x.com>', 'a@b', 'a@@b.com', '@b.com', 'a@.com', 'a b@x.com', '']) {
      expect(emailApi.singleReplyTo(bad)).toBe('');
    }
    expect(emailApi.singleReplyTo('ada@example.com.au')).toBe('ada@example.com.au');
  });

  test('an invalid RESEND_REPLY_TO falls back to support@ and logs the fallback without the address', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.RESEND_REPLY_TO = 'a@x.com, b@x.com';
    await emailApi.sendEmail(base);
    expect(sent[0].reply_to).toBe('support@fitmunch.com.au');
    const lines = warn.mock.calls.map((c) => c.join(' '));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join(' ')).not.toMatch(/x\.com/);
    warn.mockRestore();
  });

  test('values containing CR or LF are rejected, not stripped, and fall back to support@ with a log', async () => {
    for (const bad of ['a@x.com\nBcc: evil@x.com', 'a@x.com\r\nBcc: evil@x.com', 'a@x.com\n', '\ra@x.com', ['a@x.com\nb@x.com']]) {
      expect(emailApi.singleReplyTo(bad)).toBe('');
    }
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await emailApi.sendEmail({ ...base, replyTo: 'ada@example.com\r\nBcc: evil@example.com' });
    expect(sent[sent.length - 1].reply_to).toBe('support@fitmunch.com.au');
    expect(warn.mock.calls.map((c) => c.join(' ')).join(' ')).toMatch(/reply-to rejected/);
    warn.mockRestore();
  });

  test('an explicit replyTo is kept, and sendSupportInboxEmail still sets the submitter', async () => {
    await emailApi.sendEmail({ ...base, replyTo: 'ada@example.com' });
    expect(sent[0].reply_to).toBe('ada@example.com');
    process.env.SUPPORT_FORWARD_TO = 'inbox@example.com';
    await emailApi.sendSupportInboxEmail({ replyTo: 'ada@example.com', name: 'Ada', subject: 'Hi', message: 'm' });
    const fwd = sent[sent.length - 1];
    expect(fwd.reply_to).toBe('ada@example.com');
  });

  test('the sender line does not change with RESEND_FROM set', async () => {
    process.env.RESEND_FROM = 'FitMunch <hello@fitmunch.com.au>';
    await emailApi.sendEmail(base);
    expect(sent[0].from).toBe('FitMunch <hello@fitmunch.com.au>');
    delete process.env.RESEND_FROM;
  });
});

describe('F9 trial reminder', () => {
  const opts = { name: 'Sam', trialEndPhrase: 'Friday 14 November', priceLabel: 'the yearly price', userId: '3f1c2b9a-7d4e-4a55-9b1e-0c6f2d8a4e71' };
  const OPEN_URL = 'https://www.fitmunch.com.au/login.html#login';

  test('leads with planning the week, main button opens sign in, cancel link stays', async () => {
    await emailApi.sendTrialReminderEmail('sam@example.com', opts);
    const msg = sent[0];
    const firstParas = msg.text.split('\n\n').slice(0, 3).join(' ');
    expect(firstParas).toContain('Plan your week in FitMunch');
    expect(msg.html).toMatch(new RegExp(`<a href="${OPEN_URL}"[^>]*>Open my week</a>`));
    expect(msg.html).toMatch(new RegExp(`<a href="${emailApi.TRIAL_CANCEL_URL.replace(/[?.]/g, '\\$&')}"[^>]*>Cancel trial</a>`));
    expect(msg.text).toContain(`Open my week: ${OPEN_URL}`);
    expect(msg.text).not.toContain(`Open my week: ${emailApi.APP_URL}`);
    expect(msg.text).toContain(`Cancel trial: ${emailApi.TRIAL_CANCEL_URL}`);
    expect(msg.text).toContain('To cancel, use the link below, sign in and choose Cancel subscription.');
    expect(msg.text).toContain('Your trial ends on Friday 14 November.');
    expect(msg.text).toContain('the yearly price');
  });

  test('the cancel link has a padded tap target', async () => {
    await emailApi.sendTrialReminderEmail('sam@example.com', opts);
    const m = /<a href="[^"]*login\.html\?next=billing"[^>]*>/.exec(sent[0].html);
    expect(m).toBeTruthy();
    expect(m[0]).toContain('display:inline-block;padding:14px 8px;line-height:20px');
  });

  test('keeps the unsubscribe link, headers and sender line', async () => {
    await emailApi.sendTrialReminderEmail('sam@example.com', opts);
    const msg = sent[0];
    expect(msg.headers['List-Unsubscribe']).toMatch(/retention\/unsubscribe\?token=/);
    expect(msg.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(msg.text).toContain(require('./lib/email-dry-run-sink').FITMUNCH_SENDER_LINE);
    expect(msg.html).toContain('Unsubscribe from these notes');
  });

  test('copy is ASCII and free of banned words and supermarket names, in text and HTML', async () => {
    await emailApi.sendTrialReminderEmail('sam@example.com', opts);
    const msg = sent[0];
    const banned = /savings?|saving|cheap|special|budget|pty ltd|inc\.?\s*gst|woolworths|coles|aldi|iga\b|costco/i;
    expect(msg.text).not.toMatch(banned);
    expect(msg.html).not.toMatch(banned);
    expect(msg.text.split('\n').filter((l) => /Plan your week|To cancel|Open my week/.test(l)).join('')).toMatch(/^[\x20-\x7e]*$/);
    // The sender line already in the footer has a middle dot; check the lines this change wrote.
    const mine = msg.html.split('\n').filter((l) => /Plan your week|To cancel|Open my week|Cancel trial/.test(l)).join('');
    expect(mine.length).toBeGreaterThan(0);
    expect(mine).toMatch(/^[\x20-\x7e]*$/);
  });
});

describe('F9 owner signup note', () => {
  const app = express();
  app.use(express.json());
  app.use('/api', require('./api_server'));
  const flush = () => new Promise((r) => setTimeout(r, 30));
  const body = { name: 'Sam Lee', email: 'Sam@Example.com', password: 'Str0ng-pass-123!' };
  const ownerSends = () => sent.filter((m) => (m.to || []).includes(OWNER));
  let hitCount;

  beforeEach(() => {
    hitCount = 1;
    counters.resetSharedCountersForTests();
    counters.setSharedCounterQueryForTests(async (sql) => (/INSERT INTO rate_limit_counters/.test(sql) ? { rows: [{ hits: hitCount }] } : { rows: [] }));
  });

  test('flag unset: no owner send, signup still 201', async () => {
    process.env.OWNER_SIGNUP_NOTIFY_TO = OWNER;
    const r = await request(app).post('/api/auth/register').send(body);
    expect(r.status).toBe(201);
    await flush();
    expect(ownerSends()).toHaveLength(0);
  });

  test('flag other than exactly "1": no owner send', async () => {
    process.env.OWNER_SIGNUP_NOTIFY_TO = OWNER;
    process.env.OWNER_SIGNUP_NOTIFY_ENABLED = 'true';
    await request(app).post('/api/auth/register').send(body);
    await flush();
    expect(ownerSends()).toHaveLength(0);
  });

  test('flag "1": one send to OWNER_SIGNUP_NOTIFY_TO with account id and time only; response unchanged', async () => {
    process.env.OWNER_SIGNUP_NOTIFY_TO = OWNER;
    process.env.OWNER_SIGNUP_NOTIFY_ENABLED = '1';
    const r = await request(app).post('/api/auth/register').send(body);
    expect(r.status).toBe(201);
    expect(Object.keys(r.body).sort()).toEqual(['success', 'token', 'user']);
    expect(r.body.user).toEqual({ id: 'u-new', name: 'Sam Lee', email: 'sam@example.com', role: 'client' });
    await flush();
    const mail = ownerSends();
    expect(mail).toHaveLength(1);
    expect(mail[0].text).toContain('Account id: u-new');
    expect(mail[0].text).toMatch(/Signed up: \d{4}-\d{2}-\d{2}T/);
    expect(mail[0].text).not.toMatch(/Sam|sam@example/i);
    expect(mail[0].html).not.toMatch(/Sam|sam@example/i);
  });

  test('ALERT_EMAIL_TO alone does not trigger the note', async () => {
    process.env.ALERT_EMAIL_TO = OWNER;
    process.env.OWNER_SIGNUP_NOTIFY_ENABLED = '1';
    const r = await request(app).post('/api/auth/register').send(body);
    expect(r.status).toBe(201);
    await flush();
    expect(ownerSends()).toHaveLength(0);
  });

  test('flag "1" but OWNER_SIGNUP_NOTIFY_TO unset: skipped quietly', async () => {
    process.env.OWNER_SIGNUP_NOTIFY_ENABLED = '1';
    const r = await request(app).post('/api/auth/register').send(body);
    expect(r.status).toBe(201);
    await flush();
    expect(ownerSends()).toHaveLength(0);
  });

  test('shared hourly cap: the 21st note in the hour is not sent, the 20th is', async () => {
    process.env.OWNER_SIGNUP_NOTIFY_TO = OWNER;
    process.env.OWNER_SIGNUP_NOTIFY_ENABLED = '1';
    hitCount = 20;
    await request(app).post('/api/auth/register').send(body);
    await flush();
    expect(ownerSends()).toHaveLength(1);
    mockFetch();
    hitCount = 21;
    const r = await request(app).post('/api/auth/register').send(body);
    expect(r.status).toBe(201);
    await flush();
    expect(ownerSends()).toHaveLength(0);
  });

  test('a failing send never fails the signup and logs a code without PII', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.OWNER_SIGNUP_NOTIFY_TO = OWNER;
    process.env.OWNER_SIGNUP_NOTIFY_ENABLED = '1';
    global.fetch = jest.fn(async () => { throw new Error('network down for owner@example.com'); });
    const r = await request(app).post('/api/auth/register').send(body);
    expect(r.status).toBe(201);
    await flush();
    const lines = warn.mock.calls.map((c) => c.join(' ')).filter((l) => /owner-signup-note/.test(l));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join(' ')).not.toMatch(/@|Sam|example/);
    warn.mockRestore();
  });

  test('comma list sends one note per address', async () => {
    process.env.OWNER_SIGNUP_NOTIFY_TO = `${OWNER}, two@example.com`;
    process.env.OWNER_SIGNUP_NOTIFY_ENABLED = '1';
    await request(app).post('/api/auth/register').send(body);
    await flush();
    expect(ownerSends()).toHaveLength(1);
    expect(sent.filter((m) => (m.to || []).includes('two@example.com'))).toHaveLength(1);
  });
});
