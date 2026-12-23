'use strict';

/** Bolt-On 2 polish: the 9 non-blocking Shoulds from PR #300 and PR #301. No network, no email. */
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf8');
const PT = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-06-15T01:00:00.000Z');

const ENV_KEYS = ['JWT_SECRET', 'COACH_SHARE_SECRET', 'NODE_ENV'];
const saved = {};
beforeEach(() => { for (const k of ENV_KEYS) saved[k] = process.env[k]; });
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function loadBrief() {
  jest.resetModules();
  return require('./lib/coach-weekly-brief');
}

describe('PR 300 S1: responsive brief html', () => {
  it('has a small-screen media query and data-labels on every value cell', () => {
    process.env.JWT_SECRET = 'x';
    const brief = loadBrief();
    const out = brief.buildCoachBrief({
      coach: { id: PT, name: 'Sam' },
      now: NOW,
      clients: [{ name: 'Alex <b>', compliance_7d: 43, log_streak: 2, kcal_trend: 'up', last_logged: null }],
    });
    expect(out.html).toMatch(/@media \(max-width:480px\)/);
    for (const l of ['Client', 'Days logged, last 7', 'Log streak', 'Calorie trend', 'Last logged']) {
      expect(out.html).toContain(`data-label="${l}"`);
    }
    expect(out.html).toContain('attr(data-label)');
    expect(out.html).toContain('Alex &lt;b&gt;');
    expect(out.html).toContain('<table');
  });
});

describe('PR 300 S2: days logged', () => {
  it('shows a real day count and No data for missing values', () => {
    const brief = loadBrief();
    expect(brief.daysLoggedText(43)).toBe('3 of 7 days');
    expect(brief.daysLoggedText(0)).toBe('0 of 7 days');
    expect(brief.daysLoggedText(100)).toBe('7 of 7 days');
    expect(brief.daysLoggedText(250)).toBe('7 of 7 days');
    expect(brief.daysLoggedText(-5)).toBe('0 of 7 days');
    expect(brief.daysLoggedText(null)).toBe('No data');
    expect(brief.daysLoggedText(undefined)).toBe('No data');
    expect(brief.daysLoggedText('')).toBe('No data');
  });

  it('uses it in text and html with the same label', () => {
    process.env.JWT_SECRET = 'x';
    const brief = loadBrief();
    const out = brief.buildCoachBrief({ coach: { id: PT }, now: NOW, clients: [{ name: 'A', compliance_7d: 43 }, { name: 'B', compliance_7d: null }] });
    expect(out.text).toContain('Days logged, last 7: 3 of 7 days');
    expect(out.text).toContain('Days logged, last 7: No data');
    expect(out.html).toContain('3 of 7 days');
    expect(out.html).not.toContain('43%');
  });
});

describe('PR 300 S3: unsubscribe fails closed', () => {
  it('returns skipped unsubscribe_unavailable with no dead url when JWT_SECRET is unset', () => {
    delete process.env.JWT_SECRET;
    const brief = loadBrief();
    const out = brief.buildCoachBrief({ coach: { id: PT, name: 'Sam' }, now: NOW, clients: [{ name: 'A' }] });
    expect(out).toEqual({ skipped: true, reason: 'unsubscribe_unavailable' });
    expect(JSON.stringify(out)).not.toContain('brief-unsubscribe');
    expect(brief.UNSUBSCRIBE_PLACEHOLDER).toBeUndefined();
  });

  it('still honours an explicit unsubscribeUrl option', () => {
    delete process.env.JWT_SECRET;
    const brief = loadBrief();
    const out = brief.buildCoachBrief({ coach: { id: PT }, now: NOW, clients: [], unsubscribeUrl: 'https://www.fitmunch.com.au/api/retention/unsubscribe?token=t' });
    expect(out.skipped).toBeUndefined();
    expect(out.headers['List-Unsubscribe']).toContain('token=t');
  });

  it('keeps DRY_RUN hard-coded and sends nothing', () => {
    expect(read('lib/coach-weekly-brief.js')).toMatch(/const DRY_RUN = true;/);
  });
});

describe('PR 300 S4: brief-only opt-out', () => {
  it('honours the brief-only flags in addition to the global ones', () => {
    const brief = loadBrief();
    expect(brief.coachBriefOptedOut({ settings: { coachBriefOptOut: true } })).toBe(true);
    expect(brief.coachBriefOptedOut({ settings: { coach_brief_opt_out: true } })).toBe(true);
    expect(brief.coachBriefOptedOut({ settings: { email: { coachBriefOptOut: true } } })).toBe(true);
    expect(brief.coachBriefOptedOut({ settings: JSON.stringify({ coachBriefOptOut: true }) })).toBe(true);
    expect(brief.coachBriefOptedOut({ settings: { unsubscribed: true } })).toBe(true);
    expect(brief.coachBriefOptedOut({ settings: { email: { bounced: true } } })).toBe(true);
    expect(brief.coachBriefOptedOut({ settings: {} })).toBe(false);
    expect(brief.coachBriefOptedOut({ settings: { coachBriefOptOut: 'yes' } })).toBe(false);
  });

  it('does not treat the brief-only flag as a global unsubscribe', () => {
    const src = read('lib/coach-weekly-brief.js');
    expect(src).toMatch(/Spam Act legal read stays OPEN/);
    const retention = read('lib/retention-nudges.js');
    expect(retention).not.toMatch(/coachBriefOptOut|coach_brief_opt_out/);
  });
});

describe('PR 300 S5: invite opens Create Account', () => {
  const html = read('public/login.html');
  it('switches to register on a valid invite only, with hash guards', () => {
    expect(html).toMatch(/showTab\('register'\)/);
    expect(html).toContain('login|forgot|reset|verify');
    const block = html.slice(html.indexOf('function brandInvite') > -1 ? html.indexOf('(function brandInvite') : 0);
    const validGuard = block.indexOf('j.valid !== true');
    const registerCall = block.indexOf("showTab('register')");
    expect(validGuard).toBeGreaterThan(-1);
    expect(registerCall).toBeGreaterThan(validGuard);
    expect(block).toContain('startHash');
  });
});

describe('PR 301 S1: progress card referral line', () => {
  const app = read('public/app.html');
  it('is larger, higher contrast and shrink-to-fit', () => {
    expect(app).toContain('let refSize = 30;');
    expect(app).toContain("ctx.fillStyle='rgba(255,255,255,.75)'");
    expect(app).toMatch(/while \(refSize > 22 && ctx\.measureText\(refLine\)\.width > 960\)/);
    expect(app).toContain('ctx.fillText(refShown, 540, 1062);');
  });
});

describe('PR 301 S2: share page lockup', () => {
  it('renders the FitMunch lockup with the local logo on valid and generic pages', () => {
    const { renderSharePage } = require('./lib/coach-referral-share');
    const lockup = '<a class="fm-brand" href="/" aria-label="FitMunch"><img src="/assets/logo.svg" alt="" width="32" height="32"/>Fit<span>Munch</span></a>';
    for (const html of [renderSharePage({ coachName: 'Sam Coach' }), renderSharePage({})]) {
      expect(html).toContain(lockup);
      expect(html).toContain('.fm-brand{display:inline-flex;align-items:center;gap:0;');
      // EQA M-1: no flex gap between the "Fit" text and <span>Munch</span>; the logo carries the spacing.
      const brandRule = (html.match(/\.fm-brand\{[^}]*\}/) || [''])[0];
      const gap = (brandRule.match(/(?:^|[;{])gap:([^;}]*)/) || [])[1];
      expect(gap === undefined || /^0[a-z%]*$/.test(gap.trim())).toBe(true);
      expect(brandRule).not.toMatch(/column-gap:(?!0)/);
      expect(html).toMatch(/\.fm-brand img\{[^}]*margin-right:10px/);
      expect(html).toContain('/>Fit<span>Munch</span></a>');
      expect(html).toContain('#4ade80');
      expect(html).not.toMatch(/https?:\/\/[^"']*logo/);
    }
  });
});

describe('PR 301 S3: cleanName word-boundary truncation', () => {
  const { renderSharePage } = require('./lib/coach-referral-share');
  const shown = (name) => {
    const m = renderSharePage({ coachName: name }).match(/coached by ([^<]*)<\/p>/);
    return m ? m[1] : null;
  };

  it('leaves short names alone', () => {
    expect(shown('Strong Foundations PT')).toBe('Strong Foundations PT');
    expect(shown('a'.repeat(60))).toBe('a'.repeat(60));
  });

  it('cuts on a word boundary with an ellipsis, total length <= 60', () => {
    const name = 'Elite Performance and Nutrition Coaching Studio of Greater Melbourne';
    const out = shown(name);
    expect(out.length).toBeLessThanOrEqual(60);
    expect(out.endsWith('...')).toBe(true);
    const body = out.slice(0, -3);
    expect(name.startsWith(body)).toBe(true);
    expect(name.charAt(body.length)).toBe(' ');
  });

  it('trims trailing punctuation before the ellipsis', () => {
    const out = shown('Elite Performance and Nutrition Coaching, Studio of Greater Melbourne');
    expect(out).not.toMatch(/[,.;:\s]\.\.\.$/);
    expect(out.length).toBeLessThanOrEqual(60);
  });

  it('hard cuts a single very long word', () => {
    const out = shown('x'.repeat(100));
    expect(out).toBe('x'.repeat(57) + '...');
    expect(out).toHaveLength(60);
  });

  it('still escapes html after truncation', () => {
    const out = shown('<script>alert(1)</script> ' + 'word '.repeat(20));
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;script&gt;');
  });
});

describe('PR 301 S4: production secret fails closed', () => {
  const load = () => { jest.resetModules(); return require('./lib/coach-referral-share'); };

  it('throws on make and returns null on verify in production with no secrets', () => {
    const dev = (() => {
      delete process.env.COACH_SHARE_SECRET;
      delete process.env.JWT_SECRET;
      process.env.NODE_ENV = 'test';
      const m = load();
      return m.makeShareRef(PT);
    })();
    process.env.NODE_ENV = 'production';
    const prod = load();
    expect(() => prod.makeShareRef(PT)).toThrow();
    expect(prod.verifyShareRef(dev)).toBeNull();
  });

  it('keeps the dev fallback outside production and uses real secrets in production', () => {
    delete process.env.COACH_SHARE_SECRET;
    delete process.env.JWT_SECRET;
    process.env.NODE_ENV = 'test';
    const m = load();
    expect(m.verifyShareRef(m.makeShareRef(PT))).toBe(PT);
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'real-secret';
    const p = load();
    expect(p.verifyShareRef(p.makeShareRef(PT))).toBe(PT);
  });
});
