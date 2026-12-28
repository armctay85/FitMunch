'use strict';

/**
 * Day 1 and Day 7 onboarding emails. DRY_RUN is hard-on. No network:
 * global.fetch is the jest mock from jest.setup.js and must never see Resend.
 */
const request = require('supertest');

const app = require('./server.js');
const emailApi = require('./server/email.js');
const retention = require('./lib/retention-nudges');
const onboarding = require('./lib/onboarding-emails');

const ORIGINAL = {
  CRON_SECRET: process.env.CRON_SECRET,
  JWT_SECRET: process.env.JWT_SECRET,
  SMOKE: process.env.SMOKE_ACCOUNT_IDS,
};

// 11:00 in Sydney on 15 June 2026 (AEST, UTC+10).
const NOW = Date.parse('2026-06-15T01:00:00.000Z');
const ids = {
  a: '11111111-1111-4111-8111-111111111111',
  b: '22222222-2222-4222-8222-222222222222',
  c: '33333333-3333-4333-8333-333333333333',
  d: '44444444-4444-4444-8444-444444444444',
  e: '55555555-5555-4555-8555-555555555555',
  f: '66666666-6666-4666-8666-666666666666',
};

function user(id, createdAt, extra = {}) {
  return { id, email: `${id.slice(0, 8)}@example.com`, name: 'Sam Smith', settings: { emailConsent: true }, createdAt, ...extra };
}

const DAY1_OK = '2026-06-13T23:00:00.000Z'; // 26 hours old, Sydney day 1
const DAY7_OK = '2026-06-08T01:00:00.000Z'; // Sydney day 7

function cron() {
  return request(app).get('/api/cron/trial-reminders').set('Authorization', 'Bearer cron-test-secret');
}

function arm(users) {
  process.env.CRON_SECRET = 'cron-test-secret';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'onboarding-test-secret';
  process.env.RESEND_API_KEY = 're_test_onboarding_must_not_send';
  app._private.setStripeForTests({
    subscriptions: { list: jest.fn(async () => ({ data: [], has_more: false })) },
    billingPortal: { sessions: { create: jest.fn() } },
  });
  retention.setNowForTests(NOW);
  retention.setLoaderForTests(async () => []);
  onboarding.setNowForTests(NOW);
  onboarding.setLoaderForTests(async () => users);
}

let sendSpy;
beforeEach(() => {
  global.fetch.mockClear();
  sendSpy = jest.spyOn(emailApi, 'sendEmail');
});
afterEach(() => {
  const calls = sendSpy.mock.calls.length;
  const hits = global.fetch.mock.calls.filter((c) => String(c[0]).includes('resend'));
  sendSpy.mockRestore();
  for (const [key, value] of [['CRON_SECRET', ORIGINAL.CRON_SECRET], ['JWT_SECRET', ORIGINAL.JWT_SECRET], ['SMOKE_ACCOUNT_IDS', ORIGINAL.SMOKE]]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  delete process.env.RESEND_API_KEY;
  app._private.setStripeForTests(null);
  expect(calls).toBe(0);
  expect(hits).toEqual([]);
});

describe('eligibility windows', () => {
  const step = (iso) => onboarding.stepForUser(Date.parse(iso), NOW);

  test('day 1: at least 24h and fewer than 3 Sydney days', () => {
    expect(step(DAY1_OK)).toBe('day1');
    expect(step('2026-06-12T14:30:00.000Z')).toBe('day1'); // Sydney 13 Jun, 2 days
    expect(step('2026-06-14T02:00:00.000Z')).toBe(''); // 23h old: too early
    expect(step('2026-06-15T00:00:00.000Z')).toBe(''); // 1h old
    expect(step('2026-06-12T01:00:00.000Z')).toBe(''); // 3 days: too late
  });

  test('day 7: 7 to 9 Sydney days', () => {
    expect(step(DAY7_OK)).toBe('day7');
    expect(step('2026-06-06T01:00:00.000Z')).toBe('day7'); // 9 days
    expect(step('2026-06-09T01:00:00.000Z')).toBe(''); // 6 days
    expect(step('2026-06-05T01:00:00.000Z')).toBe(''); // 10 days
  });
});

describe('cron pass', () => {
  test('wired into the cron under the onboarding key, idempotent across runs', async () => {
    arm([user(ids.a, DAY1_OK), user(ids.b, DAY7_OK), user(ids.c, '2026-06-14T12:00:00.000Z')]);
    const first = await cron();
    expect(first.status).toBe(200);
    expect(first.body.onboarding).toEqual({ dryRun: true, checked: 3, queued: 2, skipped: 1, sent: 0 });
    expect(onboarding.loggedSendForTests(`onboarding:day1:${ids.a}`).kind).toBe('onboarding_day1');
    expect(onboarding.loggedSendForTests(`onboarding:day7:${ids.b}`).kind).toBe('onboarding_day7');
    const second = await cron();
    expect(second.body.onboarding).toEqual({ dryRun: true, checked: 3, queued: 0, skipped: 3, sent: 0 });
    expect(second.body.retention).toBeDefined();
  });

  test('a failing onboarding pass does not break the cron response', async () => {
    arm([]);
    onboarding.setLoaderForTests(async () => { throw new Error('boom'); });
    const res = await cron();
    expect(res.status).toBe(200);
    expect(res.body.onboarding).toEqual({ error: 'unavailable' });
    expect(res.body.retention).toBeDefined();
  });

  test('deleted or missing users, bad rows and smoke accounts are skipped', async () => {
    process.env.SMOKE_ACCOUNT_IDS = `x, ${ids.b}`;
    arm([
      null,
      { email: 'no-id@example.com', createdAt: DAY1_OK },
      user(ids.a, DAY1_OK, { email: '' }),
      user(ids.b, DAY1_OK),
      user(ids.c, DAY1_OK, { email: 'not an email' }),
      user(ids.d, undefined, { createdAt: undefined }),
    ]);
    const res = await cron();
    expect(res.body.onboarding).toEqual({ dryRun: true, checked: 6, queued: 0, skipped: 6, sent: 0 });
    const { due, skipped } = onboarding.selectDueOnboarding([user(ids.b, DAY1_OK)], NOW);
    expect(due).toEqual([]);
    expect(skipped[0].reason).toBe('smoke');
  });

  test('opt-outs and missing consent are skipped', () => {
    const rows = [
      user(ids.a, DAY1_OK, { settings: { unsubscribed: true } }),
      user(ids.b, DAY1_OK, { settings: { suppressed: true } }),
      user(ids.c, DAY1_OK, { settings: { email: { bounced: true } } }),
      user(ids.d, DAY1_OK, { settings: { complained: true } }),
      user(ids.e, DAY1_OK, { settings: {} }),
      user(ids.f, DAY1_OK),
    ];
    const { due, skipped } = onboarding.selectDueOnboarding(rows, NOW);
    expect(skipped.map((s) => s.reason)).toEqual(['unsubscribed', 'suppressed', 'bounced', 'complained', 'no_consent']);
    expect(due.map((d) => d.userId)).toEqual([ids.f]);
  });

  test('a failed delivery releases the claim so the next run can retry', async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'onboarding-test-secret';
    onboarding.resetOnboardingForTests(); // earlier tests already claimed this key
    const boom = jest.spyOn(emailApi, 'listUnsubscribeHeaders').mockImplementation(() => { throw new Error('headers down'); });
    try {
      await expect(onboarding.runOnboardingEmails({ nowMs: NOW, users: [user(ids.a, DAY1_OK)] })).rejects.toThrow('headers down');
    } finally {
      boom.mockRestore();
    }
    expect(onboarding.loggedSendForTests(`onboarding:day1:${ids.a}`)).toBeNull();
    const retry = await onboarding.runOnboardingEmails({ nowMs: NOW, users: [user(ids.a, DAY1_OK)] });
    expect(retry).toEqual({ dryRun: true, checked: 1, queued: 1, skipped: 0, sent: 0 });
  });

  test('candidate query excludes coach-invited clients', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, 'lib/onboarding-emails.js'), 'utf8');
    expect(src).toContain('AND u.pt_id IS NULL');
  });

  test('dry run never calls sendEmail or fetch, even called directly', async () => {
    expect(onboarding.DRY_RUN).toBe(true);
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'onboarding-test-secret';
    const out = await onboarding.runOnboardingEmails({ nowMs: NOW, users: [user(ids.a, DAY1_OK)] });
    expect(out).toEqual({ dryRun: true, checked: 1, queued: 1, skipped: 0, sent: 0 });
    expect(sendSpy).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('email content', () => {
  beforeEach(() => { process.env.JWT_SECRET = process.env.JWT_SECRET || 'onboarding-test-secret'; });

  const build = (step, name) => onboarding.buildOnboardingEmail({ step, name, userId: ids.a });

  test('subjects, greeting, reply line and sign off', () => {
    const d1 = build('day1', 'Sam Smith');
    const d7 = build('day7', '');
    expect(d1.subject).toBe('Start your first FitMunch plan');
    expect(d7.subject).toBe('Turn your plan into a grocery list');
    expect(d1.bodyText).toContain('Hi Sam,');
    expect(d7.bodyText).toMatch(/^Hi,$/m);
    for (const b of [d1, d7]) {
      expect(b.bodyText).toContain('If you get stuck, reply to this email. We reply within one business day.');
      expect(b.bodyText).toContain('FitMunch support');
      expect(b.bodyHtml).toContain('If you get stuck, reply to this email.');
    }
    expect(d1.bodyText).toContain('https://www.fitmunch.com.au/app.html#shopping');
    expect(d1.bodyText).toContain('save a meal plan you can follow this week');
    expect(d7.bodyText).toContain('https://www.fitmunch.com.au/pricing');
    expect(d7.bodyText).toMatch(/grocery list/);
    expect(d7.bodyText).toContain('When you are ready for more, Premium is on the pricing page and in Billing in the app.');
  });

  test('day 7 has an upgrade CTA to /pricing and no keep-premium wording', () => {
    const d7 = build('day7', 'Sam');
    expect(d7.bodyHtml).toContain('href="https://www.fitmunch.com.au/pricing"');
    expect(d7.bodyHtml).toContain('See Premium');
    expect(d7.bodyText).toContain('https://www.fitmunch.com.au/pricing');
    expect(`${d7.bodyHtml}\n${d7.bodyText}`).not.toMatch(/keep premium|keep all three/i);
  });

  test('markup names greet with Hi, and never reach the HTML', () => {
    for (const step of ['day1', 'day7']) {
      for (const bad of ['<script>alert(1)</script>', '<b>Sam</b> Smith', 'Sam & Co', 'Sam"x', '{{name}}', 'Sam>']) {
        const b = build(step, bad);
        expect(b.bodyText).toMatch(/^Hi,$/m);
        expect(b.bodyHtml).not.toContain('<script>');
        expect(b.bodyHtml).not.toContain('<b>Sam');
        expect(b.bodyHtml).not.toContain('{{name}}');
      }
    }
  });

  test('normal names are unchanged and the first name is capped at 40 characters', () => {
    expect(build('day1', "Siobhan O'Brien").bodyText).toContain("Hi Siobhan,");
    expect(build('day1', "O'Brien Smith").bodyText).toContain("Hi O'Brien,");
    expect(build('day1', 'Sam Smith').bodyText).toContain('Hi Sam,');
    expect(build('day1', "O'Brien").bodyText).toContain("Hi O'Brien,");
    expect(build('day1', "'Sam'").bodyText).toContain("Hi 'Sam',");
    expect(build('day1', '<script>alert(1)</script>').bodyText).toMatch(/^Hi,$/m);
    expect(build('day1', "O'Brien").bodyHtml).toContain('O&#39;Brien');
    const long = 'A'.repeat(60);
    const b = build('day1', `${long} Smith`);
    expect(b.bodyText).toContain(`Hi ${'A'.repeat(40)},`);
    expect(b.bodyText).not.toContain('A'.repeat(41));
  });

  test('HTML carries the visible clickable shopping and app links, footer intact', () => {
    const d1 = build('day1', 'Sam');
    const d7 = build('day7', 'Sam');
    expect(d1.bodyHtml).toContain('<a href="https://www.fitmunch.com.au/app.html#shopping"');
    expect(d1.bodyHtml).toContain('>https://www.fitmunch.com.au/app.html#shopping</a>');
    expect(d7.bodyHtml).toContain('<a href="https://www.fitmunch.com.au/app.html"');
    expect(d7.bodyHtml).toContain('>https://www.fitmunch.com.au/app.html</a>');
    for (const b of [d1, d7]) {
      expect(b.bodyHtml).toContain('Unsubscribe from these notes');
      expect(b.bodyHtml.indexOf('Unsubscribe from these notes')).toBeGreaterThan(b.bodyHtml.indexOf('FitMunch support'));
    }
    expect(d1.bodyText).toContain('Shopping list: https://www.fitmunch.com.au/app.html#shopping');
    expect(d7.bodyText).toContain('Open the app: https://www.fitmunch.com.au/app.html');
  });

  test('dry runs record dry_run and never block a later live claim', async () => {
    onboarding.resetOnboardingForTests();
    const row = { sendKey: `onboarding:day1:${ids.a}`, userId: ids.a, kind: 'onboarding_day1' };
    expect(await onboarding.claimSendForTests(row)).toBe(true);
    expect(onboarding.loggedSendForTests(row.sendKey).status).toBe('dry_run');
    expect(await onboarding.claimSendForTests(row)).toBe(false);
    const src = require('fs').readFileSync(require('path').join(__dirname, 'lib/onboarding-emails.js'), 'utf8');
    expect(src).toContain("ON CONFLICT (send_key) DO UPDATE SET status = EXCLUDED.status");
    expect(src).toContain("WHERE retention_nudge_sends.status = 'dry_run'");
    expect(src).toContain("DELETE FROM retention_nudge_sends WHERE send_key = $1 AND status = $2");
    expect(src).toMatch(/const DRY_RUN = true;/);
  });

  test('signed unsubscribe link and List-Unsubscribe headers are valid', () => {
    for (const step of ['day1', 'day7']) {
      const b = build(step, 'Sam');
      expect(b.listUnsubscribe).toMatch(/^https:\/\/www\.fitmunch\.com\.au\/api\/retention\/unsubscribe\?token=/);
      expect(b.bodyHtml).toContain('Unsubscribe from these notes');
      expect(b.bodyHtml).toContain('href="https://www.fitmunch.com.au/api/retention/unsubscribe?token=');
      expect(b.bodyText).toContain(`Unsubscribe: ${b.listUnsubscribe}`);
      const token = decodeURIComponent(b.listUnsubscribe.split('token=')[1]);
      expect(retention.userIdFromUnsubscribeToken(token)).toBe(ids.a);
      expect(emailApi.listUnsubscribeHeaders(b.listUnsubscribe)['List-Unsubscribe']).toBe(`<${b.listUnsubscribe}>`);
    }
  });

  test('copy hygiene', () => {
    for (const step of ['day1', 'day7']) {
      for (const name of ['Sam', '']) {
        const b = build(step, name);
        const blob = `${b.subject}\n${b.bodyHtml}\n${b.bodyText}`;
        expect(blob).not.toMatch(/[–—]/);
        expect(blob).not.toMatch(/saving|savings|cheap|special/i);
        expect(blob).not.toMatch(/pty ltd|inc\. ?gst|grok|google|gemini/i);
        expect(blob).not.toMatch(/trial (?:is )?(?:end|ending|ends|expire)|ends? (?:on|in|soon)|you will be charged|you'll be charged|days? left|countdown|last chance|A\$|\$\s*\d/i);
        expect(blob).not.toMatch(/woolworths|coles|aldi/i);
      }
    }
  });

  test('source file stays hard-on and clean', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, 'lib/onboarding-emails.js'), 'utf8');
    expect(src).toMatch(/const DRY_RUN = true;/);
    expect(src).not.toMatch(/process\.env\.[A-Z_]*DRY/);
    expect(src).not.toMatch(/[–—]/);
  });
});
