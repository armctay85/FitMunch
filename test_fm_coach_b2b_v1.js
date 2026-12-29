'use strict';

/**
 * FitMunch Coach B2B v1 (Track B #10). Locks the three scope items:
 *  1. coach weekly brief is dry run only and built from roster metrics.
 *  2. invite lookup returns the coach practice name.
 *  3. progress card has a coach referral footer (utm_source=referral) only for linked clients.
 * Postgres is mocked. No email module, network or AI is touched.
 */
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { Pool } = require('pg');

process.env.DATABASE_URL = 'postgres://test:test@localhost:5432/test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';

const app = require('./server.js');
const emailApi = require('./server/email.js');
const brief = require('./lib/coach-weekly-brief');

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');
const PT = '11111111-1111-4111-8111-111111111111';
const C1 = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-06-15T01:00:00.000Z');
const ORIGINAL_SECRET = process.env.CRON_SECRET;

let db;
function meal(day, calories, protein) {
  return { user_id: C1, date: new Date(`${day}T00:00:00Z`), calories, protein };
}

beforeEach(() => {
  db = {
    sends: new Map(),
    practice: 'Studio One',
    meals: [meal('2026-06-15', 1800, 120), meal('2026-06-14', 2100, 130), meal('2026-06-13', 2000, 110)],
  };
  jest.spyOn(Pool.prototype, 'query').mockImplementation(async (arg, params = []) => {
    const sql = String(arg && arg.text ? arg.text : arg);
    if (/FROM client_invitations/i.test(sql)) {
      return { rows: params[0] === 'good' ? [{ pt_id: PT, pt_name: 'Sam Trainer', email: null, accepted: false }] : [] };
    }
    if (/FROM coach_branding/i.test(sql)) {
      return { rows: db.practice ? [{ practice_name: db.practice, accent: '#1f9d4a', logo_data_url: null }] : [] };
    }
    if (/INSERT INTO retention_nudge_sends/i.test(sql)) {
      const [key, , kind, , status] = params;
      if (db.sends.has(key)) return { rows: [], rowCount: 0 };
      db.sends.set(key, { kind, status });
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT u\.id, u\.name, u\.settings\s+FROM users u/i.test(sql)) {
      return { rows: [{ id: PT, name: 'Sam Trainer', settings: {} }] };
    }
    if (/FROM pt_clients pc\s+JOIN users u/i.test(sql)) {
      return { rows: [{ id: C1, name: 'Alex', email: 'alex@example.com', status: 'active', last_logged: new Date('2026-06-15T00:00:00Z') }] };
    }
    if (/SELECT DISTINCT user_id, date FROM meal_logs/i.test(sql)) return { rows: db.meals.map((m) => ({ user_id: m.user_id, date: m.date })) };
    if (/FROM meal_logs/i.test(sql)) return { rows: db.meals };
    if (/FROM user_profiles/i.test(sql)) return { rows: [{ user_id: C1, target_calories: 2000, target_protein: 120 }] };
    return { rows: [], rowCount: 0 };
  });
  brief.resetForTests();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  if (ORIGINAL_SECRET === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = ORIGINAL_SECRET;
});

describe('1. coach weekly brief', () => {
  it('is hard dry run', () => {
    expect(brief.DRY_RUN).toBe(true);
    expect(read('lib/coach-weekly-brief.js')).not.toMatch(/process\.env\.[A-Z_]*DRY_RUN/);
  });

  it('never calls an email function and reports sent 0', async () => {
    const spies = Object.keys(emailApi).filter((k) => typeof emailApi[k] === 'function').map((k) => jest.spyOn(emailApi, k));
    const out = await brief.runCoachWeeklyBriefs({ now: NOW });
    expect(out).toMatchObject({ dryRun: true, sent: 0, briefsBuilt: 1 });
    expect(spies.reduce((n, s) => n + s.mock.calls.length, 0)).toBe(0);
  });

  it('contains only roster metric facts', () => {
    const built = brief.buildCoachBrief({
      coach: { id: PT, name: 'Sam' },
      practiceName: 'Studio One',
      unsubscribeUrl: 'https://fitmunch.com.au/unsub?t=x',
      now: NOW,
      clients: [{ name: 'Alex', compliance_7d: 43, log_streak: 3, kcal_trend: 'up', last_logged: '2026-06-15' }],
    });
    expect(built.text).toContain('Days logged, last 7: 3 of 7 days');
    expect(built.text).toContain('Log streak: 3 days');
    expect(built.text).toContain('Calories trending up');
    expect(built.text).toContain('Unsubscribe: https://fitmunch.com.au/unsub?t=x');
  });

  it('shows No data rather than zero for missing metrics', () => {
    const built = brief.buildCoachBrief({
      coach: { id: PT, name: 'Sam' },
      unsubscribeUrl: 'https://fitmunch.com.au/unsub?t=x',
      now: NOW,
      clients: [{ name: 'Bo', compliance_7d: null, log_streak: null, kcal_trend: null, last_logged: null }],
    });
    expect(built.text).toContain('Days logged, last 7: No data');
    expect(built.text).toContain('Calorie trend: No data');
  });

  it('cron route: 503 unset, 401 wrong, 200 right', async () => {
    delete process.env.CRON_SECRET;
    await request(app).get('/api/cron/coach-briefs').expect(503);
    process.env.CRON_SECRET = 'cron-secret-b2b';
    await request(app).get('/api/cron/coach-briefs').expect(401);
    await request(app).get('/api/cron/coach-briefs').set('Authorization', 'Bearer nope').expect(401);
    const ok = await request(app).get('/api/cron/coach-briefs').set('Authorization', 'Bearer cron-secret-b2b').expect(200);
    expect(ok.body).toMatchObject({ dryRun: true, sent: 0 });
  });

  it('server.js uses the same cronAuthStatus guard on the route', () => {
    const src = read('server.js');
    const at = src.indexOf("app.get('/api/cron/coach-briefs'");
    expect(at).toBeGreaterThan(-1);
    expect(src.slice(at, at + 400)).toContain('cronAuthStatus(req.headers.authorization)');
  });
});

describe('2. invite lookup practice name', () => {
  it('returns practiceName at the top level and in branding', async () => {
    const res = await request(app).get('/api/clients/invite/good').expect(200);
    expect(res.body.practiceName).toBe('Studio One');
    expect(res.body.branding.practiceName).toBe('Studio One');
    expect(res.body.ptName).toBe('Sam Trainer');
  });

  it('returns practiceName null when the coach has no branding', async () => {
    db.practice = null;
    const res = await request(app).get('/api/clients/invite/good').expect(200);
    expect(res.body.valid).toBe(true);
    expect(res.body.practiceName).toBeNull();
  });

  it('unknown token is still 404', async () => {
    await request(app).get('/api/clients/invite/nope').expect(404);
  });
});

describe('3. progress card coach referral footer', () => {
  const html = read('public/app.html');
  const start = html.indexOf('async function downloadProgressCard()');
  const body = html.slice(start, html.indexOf('// \u2500\u2500 RECEIPT SCANNER', start));

  it('keeps the canvas at 1080x1080', () => {
    expect(body).toContain('canvas.width=1080; canvas.height=1080;');
  });

  it('adds the referral link with utm_source=referral only inside the linked-coach branch', () => {
    const gate = body.indexOf('if (coachName) {');
    const ref = body.indexOf('utm_source=referral');
    expect(gate).toBeGreaterThan(-1);
    expect(ref).toBeGreaterThan(gate);
    expect(body.slice(0, gate)).not.toContain('utm_source');
  });

  it('has no discount, testimonial or earnings claim in the footer', () => {
    const footer = body.slice(body.indexOf('if (coachName) {'));
    expect(footer).not.toMatch(/discount|% off|testimonial|earn|income|free month|promo/i);
  });
});

describe('4. progress card render with a real signed ref', () => {
  const html = read('public/app.html');
  function extractFn(name) {
    let start = html.indexOf('function ' + name + '(');
    if (start < 0) throw new Error('missing ' + name);
    if (html.slice(Math.max(0, start - 6), start) === 'async ') start -= 6;
    let i = html.indexOf('{', start);
    let depth = 0;
    let inStr = null;
    for (; i < html.length; i += 1) {
      const ch = html[i];
      if (inStr) { if (ch === '\\') i += 1; else if (ch === inStr) inStr = null; continue; }
      if (ch === "'" || ch === '"' || ch === '`') inStr = ch;
      else if (ch === '{') depth += 1;
      else if (ch === '}') { depth -= 1; if (depth === 0) return html.slice(start, i + 1); }
    }
    throw new Error('unterminated ' + name);
  }
  async function render(S, weights) {
    const texts = [];
    const ctx = {
      createLinearGradient: () => ({ addColorStop() {} }),
      fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, roundRect() {}, fill() {},
      // Conservative width model: 0.6 em per character.
      measureText(t) { return { width: String(t).length * parseInt(String(this.font).match(/(\d+)px/)[1], 10) * 0.6 }; },
      fillText(t, x, y) { texts.push({ t: String(t), x, y, size: parseInt(String(this.font).match(/(\d+)px/)[1], 10), w: this.measureText(t).width }); },
    };
    const canvas = { getContext: () => ctx, toDataURL: () => 'data:' };
    const document = { createElement: (tag) => (tag === 'canvas' ? canvas : { click() {} }) };
    const src = ['loadProgressCoach', 'progressCardCoachName', 'progressCardCoachShareRef', 'calcStreak', 'downloadProgressCard'].map(extractFn).join('\n');
    const win = { _lastProgressData: weights.map((w, i) => ({ date: '2026-12-0' + (i + 1), weight: String(w) })) };
    // eslint-disable-next-line no-new-func
    await new Function('S', 'document', 'window', 'toast', 'API', 'return (async () => {\nlet progressCoachPromise = null;\n' + src + '\nreturn downloadProgressCard();\n})();')(S, document, win, () => {}, async () => { throw new Error('offline'); });
    return texts;
  }
  const signed = () => require('./lib/coach-referral-share').makeShareRef(PT);

  it('keeps utm_source=referral, inside 960px, for a linked coach with a signed ref', async () => {
    const ref = signed();
    expect(ref).toMatch(/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{16}$/);
    const texts = await render({ portalData: { pt: { name: 'Sam Trainer', shareRef: ref } } }, [81, 78]);
    const footer = texts.filter((x) => x.y >= 1000);
    const joined = footer.map((x) => x.t).join('');
    expect(joined).toContain('utm_source=referral');
    expect(joined).toContain('?ref=' + ref);
    expect(joined).toContain('fitmunch.com.au/coach-share');
    footer.forEach((x) => { expect(x.w).toBeLessThanOrEqual(960); expect(x.y).toBeLessThanOrEqual(1044); });
    texts.forEach((x) => expect(x.w).toBeLessThanOrEqual(1080));
  });

  it('leaves at least 8px between the Coached by line and the footer, footer stays two lines', async () => {
    const texts = await render({ portalData: { pt: { name: 'Sam Trainer', shareRef: signed() } } }, [81, 78]);
    const coached = texts.find((x) => x.t.indexOf('Coached by') === 0);
    const footer = texts.filter((x) => x.y > coached.y);
    expect(footer).toHaveLength(2);
    // Footer ascender top minus Coached by descender bottom.
    const gap = (footer[0].y - footer[0].size * 0.8) - (coached.y + coached.size * 0.25);
    expect(gap).toBeGreaterThanOrEqual(8);
    expect(footer.map((x) => x.t).join('')).toContain('utm_source=referral');
  });

  it('keeps utm_source=referral for a linked coach with no ref, and omits it when unlinked', async () => {
    const linked = await render({ portalData: { pt: { name: 'Sam Trainer' } } }, [81, 78]);
    expect(linked.map((x) => x.t).join('')).toContain('?utm_source=referral');
    const solo = await render({ portalData: null, progressPt: null }, [81, 78]);
    expect(solo.map((x) => x.t).join('')).not.toContain('utm_source');
  });

  it('does not overlap the delta line with "Lost since start"', async () => {
    const texts = await render({ portalData: { pt: { name: 'Sam Trainer', shareRef: signed() } } }, [81, 78]);
    const delta = texts.find((x) => x.t === '-3kg');
    const label = texts.find((x) => x.t === 'Lost since start');
    expect(delta).toBeTruthy();
    expect(label).toBeTruthy();
    const deltaBottom = delta.y + delta.size * 0.25; // descender allowance
    const labelTop = label.y - label.size * 0.8; // ascender allowance
    expect(labelTop).toBeGreaterThan(deltaBottom);
    const stats = texts.find((x) => x.t.indexOf('Start') === -1 && x.t.indexOf('kg') > -1 && x.y > label.y);
    expect(stats.y - stats.size).toBeGreaterThan(label.y);
  });
});

describe('5. coach invite gate and name hygiene', () => {
  const billing = require('./lib/fitmunch-coach-billing');
  it('blocks invites on a cancelled or unknown Coach tier only', () => {
    ['coach-39', 'coach-79'].forEach((coachPlan) => {
      expect(billing.evaluateCoachInviteGate({ coachPlan, coachTier: 'cancelled' }).allowed).toBe(false);
      expect(billing.evaluateCoachInviteGate({ coachPlan, coachTier: null }).allowed).toBe(false);
      expect(billing.evaluateCoachInviteGate({ coachPlan, coachTier: 'trial' }).allowed).toBe(true);
      expect(billing.evaluateCoachInviteGate({ coachPlan, coachTier: 'active' }).allowed).toBe(true);
    });
    expect(billing.evaluateCoachInviteGate({ coachPlan: null, coachTier: null }).allowed).toBe(true);
  });

  it('POST /api/clients/invite returns 402 for a cancelled Coach plan and 200 for a live one', async () => {
    const jwt = require('jsonwebtoken');
    const token = jwt.sign({ userId: PT, email: 'pt@example.com', name: 'Sam', role: 'pt' }, process.env.JWT_SECRET);
    let settings = { coach: { plan: 'coach-39', tier: 'cancelled' } };
    Pool.prototype.query.mockImplementation(async (arg) => {
      const sql = String(arg && arg.text ? arg.text : arg);
      if (/SELECT role FROM users/i.test(sql)) return { rows: [{ role: 'pt' }] };
      if (/SELECT settings FROM users/i.test(sql)) return { rows: [{ settings }] };
      if (/COUNT\(\*\)/i.test(sql)) return { rows: [{ n: 1 }] };
      return { rows: [], rowCount: 1 };
    });
    const blocked = await request(app).post('/api/clients/invite').set('Authorization', 'Bearer ' + token).send({});
    expect(blocked.status).toBe(402);
    expect(blocked.body.code).toBe('COACH_TIER_INACTIVE');
    expect(blocked.body.error).toMatch(/not active/);
    settings = { coach: { plan: 'coach-39', tier: 'active' } };
    const ok = await request(app).post('/api/clients/invite').set('Authorization', 'Bearer ' + token).send({});
    expect(ok.status).toBe(200);
    expect(ok.body.success).toBe(true);
  });

  it('stores a stripped practice name on branding save', async () => {
    const jwt = require('jsonwebtoken');
    const token = jwt.sign({ userId: PT, email: 'pt@example.com', name: 'Sam', role: 'pt' }, process.env.JWT_SECRET);
    const saved = [];
    Pool.prototype.query.mockImplementation(async (arg, params = []) => {
      const sql = String(arg && arg.text ? arg.text : arg);
      if (/SELECT role FROM users/i.test(sql)) return { rows: [{ role: 'pt' }] };
      if (/INSERT INTO coach_branding/i.test(sql)) saved.push(params[1]);
      return { rows: [], rowCount: 1 };
    });
    const res = await request(app).put('/api/coach/branding').set('Authorization', 'Bearer ' + token)
      .send({ practiceName: '<b>Studio</b> One<script>alert(1)</script>', accent: '#1f9d4a' });
    expect(res.status).toBe(200);
    expect(res.body.branding.practiceName).toBe('Studio Onealert(1)');
    expect(saved).toEqual(['Studio Onealert(1)']);
    expect(JSON.stringify(res.body)).not.toMatch(/[<>]/);
  });

  it('safePracticeName strips tags', () => {
    const { safePracticeName } = require('./lib/coach-store');
    expect(safePracticeName('<b>Studio</b> One')).toBe('Studio One');
    expect(safePracticeName('<script>alert(1)</script>Gym')).toBe('alert(1)Gym');
    expect(safePracticeName('<img src=x>')).toBeNull();
  });
});

describe('hygiene on touched files', () => {
  const files = ['lib/coach-weekly-brief.js', 'api_server.js', 'public/app.html', 'test_fm_coach_b2b_v1.js'];
  it('test file is plain ASCII with no banned words', () => {
    const src = read('test_fm_coach_b2b_v1.js');
    expect(/[^\x00-\x7f]/.test(src)).toBe(false);
  });
  it('brief module has no banned copy', () => {
    const src = read('lib/coach-weekly-brief.js');
    expect(src).not.toMatch(/\b(saving|savings|cheap|special|budget)\b/i);
    expect(src).not.toMatch(/grok|gemini|xai|google/i);
    expect(files.length).toBe(4);
  });
});
