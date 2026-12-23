/** Bolt-On 2 PR B: progress-card coach referral link and public share page. */
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://test:test@localhost:5432/test';

const PT_ID = '3f1c2b9a-7d4e-4a55-9b1e-0c6f2d8a4e71';
const CLIENT_ID = '5a7e1d22-1c3b-4f60-8a9d-2b4c6e8f0a13';
let dbMode = 'ok'; // ok | error | none
let practiceName = '';
let userName = 'Sam Trainer';
const pgCalls = [];

jest.mock('pg', () => ({
  Pool: class {
    query(sql, params) {
      pgCalls.push({ sql, params });
      if (dbMode === 'error') return Promise.reject(new Error('db down'));
      if (/FROM users WHERE id = \$1/.test(sql)) {
        return Promise.resolve({ rows: params[0] === PT_ID && dbMode === 'ok' ? [{ name: userName }] : [] });
      }
      if (/FROM coach_branding/.test(sql)) {
        return Promise.resolve({ rows: practiceName ? [{ practice_name: practiceName, accent: '#1f9d4a', logo_data_url: null }] : [] });
      }
      if (/FROM pt_clients pc JOIN users u/.test(sql)) {
        return Promise.resolve({ rows: dbMode === 'linked' ? [{ name: 'Sam Trainer', email: 'sam@example.com', pt_id: PT_ID }] : [] });
      }
      return Promise.resolve({ rows: [] });
    }
    on() { return this; }
    end() { return Promise.resolve(); }
  },
}));
jest.mock('./server/storage.js', () => {
  const actual = jest.requireActual('./server/storage.js');
  return {
    ...actual,
    getUserById: jest.fn(async () => ({ id: 'u1', email: 'me@example.com', subscriptionTier: 'free', settings: {} })),
    getProfile: jest.fn(async () => null),
    getMealLogsForPeriod: jest.fn(async () => []),
    getRecentWorkouts: jest.fn(async () => []),
    getProgressHistory: jest.fn(async () => []),
  };
});

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const share = require('./lib/coach-referral-share');

const JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';
const app = express();
app.use(express.json());
app.use(share.router);
app.use('/api', require('./api_server'));

const appHtml = fs.readFileSync(path.join(__dirname, 'public', 'app.html'), 'utf8');
const forPts = fs.readFileSync(path.join(__dirname, 'public', 'for-pts.html'), 'utf8');

beforeEach(() => { dbMode = 'ok'; practiceName = ''; userName = 'Sam Trainer'; pgCalls.length = 0; });

describe('share ref', () => {
  test('round trip', () => {
    const ref = share.makeShareRef(PT_ID);
    expect(ref).toMatch(/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{16}$/);
    expect(share.verifyShareRef(ref)).toBe(PT_ID);
    expect(ref).not.toContain(PT_ID);
  });
  test('first segment is encrypted, not the plain pt uuid bytes', () => {
    const crypto = require('crypto');
    const ref = share.makeShareRef(PT_ID);
    const seg = Buffer.from(ref.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    const plain = Buffer.from(PT_ID.replace(/-/g, ''), 'hex');
    expect(seg.length).toBe(16);
    expect(seg.equals(plain)).toBe(false);
    const secret = process.env.COACH_SHARE_SECRET || process.env.JWT_SECRET || 'fitmunch-dev-secret';
    const key = crypto.createHmac('sha256', secret).update('fm-coach-share-enc-v1').digest().subarray(0, 16);
    const d = crypto.createDecipheriv('aes-128-ecb', key, null);
    d.setAutoPadding(false);
    const dec = Buffer.concat([d.update(seg), d.final()]);
    expect(dec.equals(plain)).toBe(true);
    expect(share.verifyShareRef(ref)).toBe(PT_ID);
  });
  test('tampered, malformed, wrong length, non-string', () => {
    const ref = share.makeShareRef(PT_ID);
    const [id, mac] = ref.split('.');
    const flipped = mac.slice(0, -1) + (mac.slice(-1) === 'A' ? 'B' : 'A');
    expect(share.verifyShareRef(id + '.' + flipped)).toBeNull();
    const otherId = share.makeShareRef(CLIENT_ID).split('.')[0];
    expect(share.verifyShareRef(otherId + '.' + mac)).toBeNull();
    expect(share.verifyShareRef('not-a-ref')).toBeNull();
    expect(share.verifyShareRef(ref + 'x')).toBeNull();
    expect(share.verifyShareRef(ref.slice(0, -1))).toBeNull();
    expect(share.verifyShareRef(['a'])).toBeNull();
    expect(share.verifyShareRef(undefined)).toBeNull();
    expect(() => share.makeShareRef('nope')).toThrow();
  });
});

describe('GET /coach-share', () => {
  const generic = 'Shared from a FitMunch progress card';
  test('valid ref shows the coach name', async () => {
    const r = await request(app).get('/coach-share').query({ ref: share.makeShareRef(PT_ID) });
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/html/);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.text).toContain('Shared by a client coached by Sam Trainer');
  });
  test('practice name is escaped', async () => {
    practiceName = '<img src=x onerror=alert(1)>';
    const r = await request(app).get('/coach-share').query({ ref: share.makeShareRef(PT_ID) });
    expect(r.status).toBe(200);
    expect(r.text).not.toContain('<img src=x');
    expect(r.text.match(/<img/gi)).toHaveLength(1);
    expect(r.text).toContain('<img src="/assets/logo.svg"');
    expect(r.text).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
  test('generic page for missing, unknown, tampered, array-bad refs', async () => {
    const good = share.makeShareRef(PT_ID);
    const unknown = share.makeShareRef(CLIENT_ID);
    const tampered = good.slice(0, -1) + (good.slice(-1) === 'A' ? 'B' : 'A');
    for (const q of ['', '?ref=' + unknown, '?ref=' + tampered, '?ref=zzz', '?ref[a]=b']) {
      const r = await request(app).get('/coach-share' + q);
      expect(r.status).toBe(200);
      expect(r.text).toContain(generic);
      expect(r.text).not.toContain('coached by');
    }
  });
  test('array ref uses the first value', async () => {
    const good = share.makeShareRef(PT_ID);
    const r = await request(app).get('/coach-share?ref=' + good + '&ref=junk');
    expect(r.text).toContain('coached by Sam Trainer');
  });
  test('DB error falls back to generic', async () => {
    dbMode = 'error';
    const r = await request(app).get('/coach-share').query({ ref: share.makeShareRef(PT_ID) });
    expect(r.status).toBe(200);
    expect(r.text).toContain(generic);
  });
  test('page copy and links are safe', async () => {
    const r = await request(app).get('/coach-share').query({ ref: share.makeShareRef(PT_ID) });
    const html = r.text;
    expect(html).not.toMatch(/discount|% off|free month|reward|testimonial|earn|income|\$\d/i);
    expect(html).not.toMatch(/[–—]/);
    expect(html).toContain('<meta name="robots" content="noindex,nofollow">');
    expect(html).toContain('<title>FitMunch Coach for personal trainers</title>');
    expect(html).not.toMatch(/<script/i);
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs.sort()).toEqual(['/', '/', '/for-pts?utm_source=referral']); // brand lockup + "Track your own food"
    expect(html).toContain('VIC, Australia');
    expect(html).not.toContain(share.makeShareRef(PT_ID));
  });
});

describe('/portal/me shareRef', () => {
  const token = jwt.sign({ userId: CLIENT_ID }, JWT_SECRET);
  test('linked client gets a verifying shareRef', async () => {
    dbMode = 'linked';
    const r = await request(app).get('/api/portal/me').set('Authorization', 'Bearer ' + token);
    expect(r.status).toBe(200);
    expect(r.body.pt.name).toBe('Sam Trainer');
    expect(share.verifyShareRef(r.body.pt.shareRef)).toBe(PT_ID);
  });
  test('unlinked client gets pt null', async () => {
    const r = await request(app).get('/api/portal/me').set('Authorization', 'Bearer ' + token);
    expect(r.status).toBe(200);
    expect(r.body.pt).toBeNull();
  });
});

describe('app.html progress card', () => {
  const fn = appHtml.slice(appHtml.indexOf('async function downloadProgressCard()'), appHtml.indexOf('// ── RECEIPT SCANNER'));
  test('referral line is inside the coach branch only', () => {
    expect(fn).toContain('utm_source=referral');
    const branchStart = fn.indexOf('if (coachName) {');
    const refAt = fn.indexOf('Coach tools: fitmunch.com.au/coach-share');
    const branchEnd = fn.indexOf('const link=document.createElement');
    expect(branchStart).toBeGreaterThan(-1);
    expect(refAt).toBeGreaterThan(branchStart);
    expect(refAt).toBeLessThan(branchEnd);
    expect(fn.match(/coach-share/g)).toHaveLength(1);
    expect(fn).toContain('ctx.fillText(refShown, 540, 1038)');
    expect(fn).toContain('ctx.fillText(shown, 540, 1002)');
  });
  test('canvas stays 1080x1080 and copy has no offer', () => {
    expect(fn).toContain('canvas.width=1080; canvas.height=1080;');
    expect(fn).toContain('progressCardCoachShareRef()');
    expect(fn.slice(fn.indexOf('Referral line'))).not.toMatch(/discount|free|reward|earn|income/i);
  });
});

describe('for-pts.html referral note', () => {
  test('hidden by default, set via textContent', () => {
    expect(forPts).toMatch(/<p id="fm-referral-note" hidden><\/p>/);
    const script = forPts.slice(forPts.indexOf('fm-referral-note"'), forPts.indexOf('<h1>Client meal plans'));
    expect(script).toContain("get(\"utm_source\")===\"referral\"");
    expect(script).toContain('textContent');
    expect(script).not.toContain('innerHTML');
  });
});
