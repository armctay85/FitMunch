/**
 * FM-31: the progress card names the coach when the client is linked to one.
 * Also: POST /api/progress/log accepts a valid Bearer token. The app stores it as
 * localStorage 'fm_token'; a script reading 'token' sends no valid header and gets 401.
 */
jest.mock('./server/storage.js', () => {
  const actual = jest.requireActual('./server/storage.js');
  return { ...actual, logProgress: jest.fn(async (userId, data) => ({ id: 1, user_id: userId, ...data })) };
});
jest.mock('pg', () => ({ Pool: class { query() { return Promise.resolve({ rows: [] }); } } }));

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const html = fs.readFileSync(path.join(__dirname, 'public', 'app.html'), 'utf8');

function extractFn(name) {
  let start = html.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`missing ${name}`);
  if (html.slice(Math.max(0, start - 6), start) === 'async ') start -= 6;
  let i = html.indexOf('{', start);
  let depth = 0;
  let inStr = null;
  for (; i < html.length; i += 1) {
    const ch = html[i];
    if (inStr) {
      if (ch === '\\') i += 1;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') inStr = ch;
    else if (ch === '{') depth += 1;
    else if (ch === '}') { depth -= 1; if (depth === 0) return html.slice(start, i + 1); }
  }
  throw new Error(`unterminated ${name}`);
}

async function drawCard(S, API) {
  const texts = [];
  const ctx = {
    createLinearGradient: () => ({ addColorStop() {} }),
    fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, roundRect() {}, fill() {},
    measureText(t) { return { width: String(t).length * (parseInt(String(this.font).match(/(\d+)px/)[1], 10) * 0.55) }; },
    fillText(t, x, y) { texts.push({ t: String(t), x, y, font: this.font }); },
  };
  const canvas = { getContext: () => ctx, toDataURL: () => 'data:' };
  const document = { createElement: (tag) => (tag === 'canvas' ? canvas : { click() {} }) };
  const src = ['loadProgressCoach', 'progressCardCoachName', 'progressCardCoachShareRef', 'calcStreak', 'downloadProgressCard'].map(extractFn).join('\n');
  const win = { _lastProgressData: [{ date: '2026-12-01', weight: '80' }, { date: '2026-12-20', weight: '78' }] };
  // eslint-disable-next-line no-new-func
  const offline = async () => { throw new Error('offline'); };
  await new Function('S', 'document', 'window', 'toast', 'API', `return (async () => {\nlet progressCoachPromise = null;\n${src}\nreturn downloadProgressCard();\n})();`)(S, document, win, () => {}, API || offline);
  return { texts, ctx };
}

describe('progress card coach credit', () => {
  it('loads the coach itself when portalData was never loaded', async () => {
    const S = { user: { name: 'Jo' }, portalData: null };
    const API = jest.fn(async () => ({ success: true, recentMeals: [], pt: { name: 'Sam Coach' } }));
    const { texts } = await drawCard(S, API);
    expect(API).toHaveBeenCalledWith('/portal/me');
    expect(texts.map((x) => x.t)).toContain('Coached by Sam Coach');
    expect(S.portalData).toBeNull();
  });

  it('still downloads the card without a credit when the coach load fails', async () => {
    const { texts } = await drawCard({ user: { name: 'Jo' }, portalData: null });
    expect(texts.some((x) => /Coached by/.test(x.t))).toBe(false);
    expect(texts.some((x) => x.t === 'FitMunch')).toBe(true);
  });

  it('shows Coached by <name> when linked', async () => {
    const { texts } = await drawCard({ user: { name: 'Jo Client' }, portalData: { recentMeals: [], pt: { name: 'Alex Trainer', email: 'a@example.com' } } });
    expect(texts.map((x) => x.t)).toContain('Coached by Alex Trainer');
  });

  it('shows nothing extra when there is no coach', async () => {
    for (const S of [
      { user: { name: 'Jo' }, portalData: { recentMeals: [], pt: null } },
      { user: { name: 'Jo' }, portalData: { recentMeals: [] } },
      { user: { name: 'Jo' }, portalData: null },
      { user: { name: 'Jo' } },
      { user: { name: 'Jo' }, portalData: { pt: { name: '   ' } } },
    ]) {
      const { texts } = await drawCard(S);
      expect(texts.some((x) => /Coached by/.test(x.t))).toBe(false);
      expect(texts.some((x) => x.t === 'FitMunch')).toBe(true);
    }
  });

  it('fits a very long name inside the 1080px canvas', async () => {
    const { texts, ctx } = await drawCard({ user: { name: 'Jo' }, portalData: { pt: { name: 'Bartholomew '.repeat(12).trim() } } });
    const line = texts.find((x) => /^Coached by/.test(x.t));
    expect(line).toBeTruthy();
    ctx.font = line.font;
    expect(ctx.measureText(line.t).width).toBeLessThanOrEqual(920);
    expect(line.y).toBeLessThanOrEqual(1080);
  });

  it('does not add dashes to the card source', () => {
    const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
    expect(extractFn('progressCardCoachName')).not.toMatch(dashes);
  });
});

describe('POST /api/progress/log auth', () => {
  const JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
  let app;
  beforeAll(() => {
    const a = express();
    a.use(express.json());
    a.use('/api', require('./api_server'));
    app = a;
  });

  it('accepts a valid Bearer token (the fm_token value)', async () => {
    const token = jwt.sign({ userId: '11111111-1111-4111-8111-111111111111', name: 'Jo' }, JWT_SECRET);
    const r = await request(app).post('/api/progress/log').set('Authorization', `Bearer ${token}`).send({ weight: 80 });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
  });

  it('401 Unauthorised when no Bearer header is sent (script read the wrong storage key)', async () => {
    const r = await request(app).post('/api/progress/log').send({ weight: 80 });
    expect(r.status).toBe(401);
    expect(r.body.error).toBe('Unauthorised');
  });

  it('401 for a null or garbage token', async () => {
    const r = await request(app).post('/api/progress/log').set('Authorization', 'Bearer null').send({ weight: 80 });
    expect(r.status).toBe(401);
  });

  it('the app stores its token under fm_token, not token', () => {
    expect(html).toContain("localStorage.getItem('fm_token')");
    expect(html).not.toContain("localStorage.getItem('token')");
  });
});

describe('progress card coach credit uses practice name', () => {
  it('shows the practice name when the coach has one', async () => {
    const { texts } = await drawCard({ user: { name: 'Jo' }, portalData: { recentMeals: [], pt: { name: 'Alex Trainer', practiceName: 'Alex Strength Studio' } } });
    expect(texts.map((x) => x.t)).toContain('Coached by Alex Strength Studio');
  });
  it('falls back to the coach account name when no practice name is set', async () => {
    for (const pt of [{ name: 'Alex Trainer' }, { name: 'Alex Trainer', practiceName: '  ' }]) {
      const { texts } = await drawCard({ user: { name: 'Jo' }, portalData: { recentMeals: [], pt } });
      expect(texts.map((x) => x.t)).toContain('Coached by Alex Trainer');
    }
  });
});
