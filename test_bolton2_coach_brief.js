'use strict';

/**
 * Bolt-On 2 PR A: coach weekly brief (dry run), cron route, branded invite lookup.
 * Postgres is mocked. No email module, network or AI is touched.
 */
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { Pool } = require('pg');

process.env.DATABASE_URL = 'postgres://test:test@localhost:5432/test';
// The brief fails closed without a signed unsubscribe URL, which needs JWT_SECRET.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';

const app = require('./server.js');
const emailApi = require('./server/email.js');
const brief = require('./lib/coach-weekly-brief');
const coachStore = require('./lib/coach-store');
const { computeClientMetrics } = require('./lib/coach-roster-metrics');

const ORIGINAL_SECRET = process.env.CRON_SECRET;
const NOW = new Date('2026-06-15T01:00:00.000Z'); // Monday 11:00 Sydney
const PT = '11111111-1111-4111-8111-111111111111';
const C1 = '22222222-2222-4222-8222-222222222222';
const C2 = '33333333-3333-4333-8333-333333333333';
const XSS = '<img src=x onerror=alert(1)>';

const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const PNG = `data:image/png;base64,${b64([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0])}`;

let spy;
let db;

function meal(userId, day, calories, protein) {
  return { user_id: userId, date: new Date(`${day}T00:00:00Z`), calories, protein };
}

function freshDb(extra = {}) {
  return {
    coaches: [{ id: PT, name: `Coach ${XSS}`, settings: {} }],
    clients: [
      { id: C1, name: `Alex ${XSS}`, email: 'alex@example.com', status: 'active', last_logged: new Date('2026-06-15T00:00:00Z') },
      { id: C2, name: 'Bo', email: 'bo@example.com', status: 'active', last_logged: null },
    ],
    meals: [
      meal(C1, '2026-06-15', 1800, 120),
      meal(C1, '2026-06-14', 2100, 130),
      meal(C1, '2026-06-13', 2000, 110),
      meal(C1, '2026-06-05', 1500, 90),
    ],
    profiles: [{ user_id: C1, target_calories: 2000, target_protein: 120 }],
    branding: { [PT]: { practice_name: `Studio ${XSS}`, accent: '#1f9d4a', logo_data_url: null } },
    brandingThrows: false,
    invites: { good: { pt_id: PT, pt_name: 'Sam Trainer', email: null, accepted: false } },
    sends: new Map(),
    ...extra,
  };
}

function installPool() {
  spy = jest.spyOn(Pool.prototype, 'query').mockImplementation(async (arg, params = []) => {
    const sql = String(arg && arg.text ? arg.text : arg);
    if (/FROM client_invitations/i.test(sql)) {
      const row = db.invites[params[0]];
      return { rows: row ? [row] : [] };
    }
    if (/FROM coach_branding/i.test(sql)) {
      if (db.brandingThrows) throw new Error('branding down');
      const row = db.branding[params[0]];
      return { rows: row ? [row] : [] };
    }
    if (/INSERT INTO retention_nudge_sends/i.test(sql)) {
      const [key, , kind, , status] = params;
      const cur = db.sends.get(key);
      if (!cur) { db.sends.set(key, { kind, status }); return { rows: [], rowCount: 1 }; }
      if (cur.status === 'dry_run' && status !== 'dry_run') { cur.status = status; return { rows: [], rowCount: 1 }; }
      return { rows: [], rowCount: 0 };
    }
    if (/SELECT u\.id, u\.name, u\.settings\s+FROM users u/i.test(sql)) return { rows: db.coaches };
    if (/FROM pt_clients pc\s+JOIN users u/i.test(sql)) return { rows: db.clients.filter((c) => c.status === 'active') };
    if (/SELECT DISTINCT user_id, date FROM meal_logs/i.test(sql)) {
      return { rows: db.meals.map((m) => ({ user_id: m.user_id, date: m.date })) };
    }
    if (/FROM meal_logs/i.test(sql)) return { rows: db.meals };
    if (/FROM user_profiles/i.test(sql)) return { rows: db.profiles };
    return { rows: [], rowCount: 0 };
  });
}

let emailSpies;
beforeEach(() => {
  db = freshDb();
  installPool();
  brief.resetForTests();
  emailSpies = Object.keys(emailApi)
    .filter((k) => typeof emailApi[k] === 'function')
    .map((k) => jest.spyOn(emailApi, k));
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  if (ORIGINAL_SECRET === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = ORIGINAL_SECRET;
});

function emailCalls() {
  return emailSpies.reduce((n, s) => n + s.mock.calls.length, 0);
}

describe('GET /api/cron/coach-briefs', () => {
  it('is 503 when CRON_SECRET is unset', async () => {
    delete process.env.CRON_SECRET;
    await request(app).get('/api/cron/coach-briefs').expect(503);
  });

  it('is 401 without a header or with a wrong secret', async () => {
    process.env.CRON_SECRET = 'cron-secret-test';
    await request(app).get('/api/cron/coach-briefs').expect(401);
    await request(app).get('/api/cron/coach-briefs').set('Authorization', 'Bearer nope').expect(401);
  });

  it('is 200 dry run with sent 0 for the right secret', async () => {
    process.env.CRON_SECRET = 'cron-secret-test';
    const res = await request(app).get('/api/cron/coach-briefs').set('Authorization', 'Bearer cron-secret-test').expect(200);
    expect(res.body.dryRun).toBe(true);
    expect(res.body.sent).toBe(0);
    expect(emailCalls()).toBe(0);
  });
});

describe('coach weekly brief', () => {
  const meals1 = () => db.meals.filter((m) => m.user_id === C1);

  it('is hard-wired to dry run', () => {
    expect(brief.DRY_RUN).toBe(true);
    expect(fs.readFileSync(path.join(__dirname, 'lib/coach-weekly-brief.js'), 'utf8')).toMatch(/const DRY_RUN = true;/);
  });

  it('uses only the roster metric values and sends nothing', async () => {
    const out = await brief.runCoachWeeklyBriefs({ now: NOW });
    expect(out).toMatchObject({ dryRun: true, coachesProcessed: 1, briefsBuilt: 1, sent: 0 });
    expect(emailCalls()).toBe(0);

    const m1 = computeClientMetrics(meals1(), { target_calories: 2000, target_protein: 120 }, NOW, meals1().map((m) => m.date));
    const m2 = computeClientMetrics([], {}, NOW, []);
    const built = brief.buildCoachBrief({
      coach: db.coaches[0],
      practiceName: 'Studio',
      now: NOW,
      clients: [
        { ...db.clients[0], ...m1 },
        { ...db.clients[1], ...m2 },
      ],
    });
    expect(built.text).toContain(`Days logged, last 7: ${Math.round(m1.compliance_7d * 7 / 100)} of 7 days`);
    expect(built.text).toContain(`Log streak: ${m1.log_streak} ${m1.log_streak === 1 ? 'day' : 'days'}`);
    expect(built.text).toContain('Calorie trend: No data');
    expect(built.text).toContain('Last logged: No logs yet');
    expect(built.text).toContain('You have 2 active clients');
    expect(built.subject).toBe('Your weekly client brief: 2 clients');
    expect(built.text).toMatch(/Unsubscribe: https:\/\/www\.fitmunch\.com\.au\/api\//);
    expect(built.headers['List-Unsubscribe']).toMatch(/^<https:\/\/www\.fitmunch\.com\.au\/api\//);
    expect(built.html).toContain('Unsubscribe');
    expect(`${built.text}${built.html}`).not.toMatch(/[–—]/);
  });

  it('escapes coach, practice and client names in html', () => {
    const built = brief.buildCoachBrief({
      coach: { id: PT, name: XSS },
      practiceName: `Studio ${XSS}`,
      now: NOW,
      clients: [{ id: C1, name: XSS, compliance_7d: 43, log_streak: 1, kcal_trend: 'up', last_logged: null }],
    });
    expect(built.html).not.toContain('<img');
    expect(built.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    const withQuotes = brief.buildCoachBrief({ coach: { id: PT, name: `A"B'C&D` }, clients: [], now: NOW });
    expect(withQuotes.html).toContain('A&quot;B&#39;C&amp;D');
  });

  it('logs counts only, never emails or names', async () => {
    await brief.runCoachWeeklyBriefs({ now: NOW });
    const logged = console.log.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logged).toContain(`[coach-weekly-brief] dry-run coach=${PT} clients=2 week=week-of-2026-06-15`);
    expect(logged).not.toMatch(/@example\.com|Alex|onerror/);
  });

  it('is idempotent within a week and does not block a later live send', async () => {
    const first = await brief.runCoachWeeklyBriefs({ now: NOW });
    const second = await brief.runCoachWeeklyBriefs({ now: NOW });
    expect(first.duplicates).toBe(0);
    expect(second.duplicates).toBe(1);
    expect(db.sends.size).toBe(1);
    const key = `coach_brief:${PT}:week-of-2026-06-15`;
    expect(db.sends.get(key)).toEqual({ kind: 'coach_weekly_brief', status: 'dry_run' });
    // A live send may take over the dry_run row.
    const live = await brief.recordBrief(new Pool(), { ptId: PT, sendKey: key, day: '2026-06-15', status: 'sent' });
    expect(live.duplicate).toBe(false);
    expect(db.sends.get(key).status).toBe('sent');
    // A later dry run cannot overwrite the live row.
    await brief.runCoachWeeklyBriefs({ now: NOW });
    expect(db.sends.get(key).status).toBe('sent');
  });

  it('falls back to memory when the sends table fails', async () => {
    const inner = spy.getMockImplementation();
    spy.mockImplementation(async (arg, params) => {
      if (/INSERT INTO retention_nudge_sends/i.test(String(arg))) throw new Error('table gone');
      return inner(arg, params);
    });
    const a = await brief.runCoachWeeklyBriefs({ now: NOW });
    const b = await brief.runCoachWeeklyBriefs({ now: NOW });
    expect(a.errors).toBe(0);
    expect(a.briefsBuilt).toBe(1);
    expect(b.duplicates).toBe(1);
  });

  it('returns a safe summary without DATABASE_URL', async () => {
    const saved = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const out = await brief.runCoachWeeklyBriefs({ now: NOW });
      expect(out).toMatchObject({ dryRun: true, coachesProcessed: 0, briefsBuilt: 0, sent: 0 });
    } finally {
      process.env.DATABASE_URL = saved;
    }
  });
});

describe('GET /api/clients/invite/:token branding', () => {
  const get = (t = 'good') => request(app).get(`/api/clients/invite/${t}`);

  it('returns sanitised branding for a valid invite', async () => {
    db.branding[PT] = { practice_name: '  Studio\u0000 One  ', accent: '#1F9', logo_data_url: PNG };
    const res = await get().expect(200);
    expect(res.body).toMatchObject({ valid: true, ptName: 'Sam Trainer' });
    expect(res.body.branding).toEqual({ practiceName: 'Studio One', accent: '#1F9', logoDataUrl: PNG });
  });

  it('strips an invalid accent, svg logo, external logo and oversized logo', async () => {
    const cases = [
      `data:image/svg+xml;base64,${b64('<svg onload=alert(1)/>')}`,
      'https://evil.example/logo.png',
      'javascript:alert(1)',
      `${PNG} `,
      `data:image/png;base64,${b64(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(400 * 1024)]))}`,
      `data:image/png;base64,${b64([0xff, 0xd8, 0xff, 0])}`, // wrong magic for png
    ];
    for (const logo of cases) {
      db.branding[PT] = { practice_name: 'Studio', accent: 'red; background:url(x)', logo_data_url: logo };
      const res = await get().expect(200);
      expect(res.body.valid).toBe(true);
      expect(res.body.branding).toEqual({ practiceName: 'Studio', accent: null, logoDataUrl: null });
    }
  });

  it('truncates the practice name to 80 characters', async () => {
    db.branding[PT] = { practice_name: 'x'.repeat(200), accent: null, logo_data_url: null };
    const res = await get().expect(200);
    expect(res.body.branding.practiceName).toHaveLength(80);
  });

  it('gives branding null when there is no branding row', async () => {
    db.branding = {};
    const res = await get().expect(200);
    expect(res.body.valid).toBe(true);
    expect(res.body.branding).toBeNull();
  });

  it('still validates the invite when the branding query throws', async () => {
    db.brandingThrows = true;
    const res = await get().expect(200);
    expect(res.body).toMatchObject({ valid: true, ptName: 'Sam Trainer', branding: null });
  });

  it('keeps 404 for an invalid invite and reveals no branding', async () => {
    const res = await get('missing').expect(404);
    expect(res.body.valid).toBe(false);
    expect(res.body).not.toHaveProperty('branding');
  });

  it('exposes the sanitiser helpers with strict behaviour', () => {
    expect(coachStore.safeAccent('#abc')).toBe('#abc');
    expect(coachStore.safeAccent('#abcd')).toBeNull();
    expect(coachStore.safePracticeName('   ')).toBeNull();
    expect(coachStore.safeLogoDataUrl(PNG)).toBe(PNG);
  });
});

describe('vercel.json crons', () => {
  it('lists the coach brief cron and keeps trial reminders', () => {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'vercel.json'), 'utf8'));
    expect(cfg.crons).toEqual(expect.arrayContaining([
      { path: '/api/cron/trial-reminders', schedule: '0 21 * * *' },
      { path: '/api/cron/coach-briefs', schedule: '0 22 * * 0' },
    ]));
  });
});
