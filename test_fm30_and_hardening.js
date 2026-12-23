/** FM-30 coaching prompts, weekly brief last-logged fix, and PR #305 Shoulds S-1 to S-4. */
const express = require('express');
const request = require('supertest');
const { buildCoachingPrompts, daysSince } = require('./lib/coach-prompts');
const brief = require('./lib/coach-weekly-brief');
const { attachMetrics } = require('./lib/coach-roster-metrics');
const sink = require('./lib/email-dry-run-sink');
const { createCoachBriefPrefsRouter } = require('./lib/coach-brief-prefs');

const NOW = new Date('2026-12-24T02:00:00Z');
const UNSUB = 'https://www.fitmunch.com.au/unsubscribe?token=abc';

const healthy = {
  avg_protein_7d: 150, target_protein: 150, compliance_7d: 100, last_logged: '2026-12-24',
  avg_kcal_7d: 2400, target_calories: 2400, meals_7d: 20,
};

describe('buildCoachingPrompts', () => {
  it('healthy client has no prompts', () => {
    expect(buildCoachingPrompts(healthy, { now: NOW })).toEqual([]);
  });

  it('under protein', () => {
    const out = buildCoachingPrompts({ ...healthy, avg_protein_7d: 100 }, { now: NOW });
    expect(out).toEqual([{ code: 'under_protein', message: 'Under protein target: avg 100g vs 150g target (7d). Check meal protein anchors.' }]);
  });

  it('accepts nested and profile target names', () => {
    const c = { avg_protein_7d: 50, targets: { protein: 150 } };
    expect(buildCoachingPrompts(c, { now: NOW }).some((p) => p.code === 'under_protein')).toBe(true);
    const d = { avg_protein_7d: 50, profile_protein_target: 150 };
    expect(buildCoachingPrompts(d, { now: NOW }).some((p) => p.code === 'under_protein')).toBe(true);
  });

  it('clamps a negative average protein to 0g', () => {
    const out = buildCoachingPrompts({ ...healthy, avg_protein_7d: -5 }, { now: NOW });
    const p = out.find((x) => x.code === 'under_protein');
    expect(p.message).toMatch(/avg 0g/);
    expect(p.message).not.toMatch(/-5/);
  });

  it('page CSS and detail markup for coaching prompts', () => {
    const html = require('fs').readFileSync(require('path').join(__dirname, 'public', 'app.html'), 'utf8');
    expect(html).toMatch(/@media \(max-width: 480px\) \{\s*\.client-row\{flex-wrap:wrap\}\s*\.c-prompts\{padding-left:0\}/);
    expect(html).toMatch(/\.c-prompt\{[^}]*color:#78350f/);
    expect(html).toMatch(/\.c-prompts-detail\{padding-left:0\}/);
    expect(html).toMatch(/d\.coaching_prompts\.length[\s\S]*Coaching Prompts[\s\S]*renderPromptChips\(d\.coaching_prompts, 'c-prompts-detail'\)/);
  });

  it('skipping logs by low compliance or stale last log', () => {
    const a = buildCoachingPrompts({ ...healthy, compliance_7d: 29 }, { now: NOW });
    expect(a[0]).toEqual({ code: 'skipping_logs', message: 'Skipping logs: logged 2 of 7 days (logged today). Quick check-in suggested.' });
    const b = buildCoachingPrompts({ ...healthy, last_logged: '2026-12-20' }, { now: NOW });
    expect(b[0].code).toBe('skipping_logs');
    expect(b[0].message).toMatch(/last log 4d ago/);
    expect(buildCoachingPrompts({ ...healthy, last_logged: '2026-12-23' }, { now: NOW })).toEqual([]);
  });

  it('missing logs', () => {
    for (const v of [null, undefined, '']) {
      const out = buildCoachingPrompts({ ...healthy, last_logged: v }, { now: NOW });
      expect(out).toEqual([{ code: 'no_logs', message: 'No meal logs recorded yet. Check in on first log.' }]);
    }
  });

  it('low calories and logged meals without totals', () => {
    const out = buildCoachingPrompts({ ...healthy, avg_kcal_7d: 1500 }, { now: NOW });
    expect(out).toEqual([{ code: 'low_calories', message: 'Missing calories: avg 1500 kcal vs 2400 kcal target (7d). Confirm full-day logging.' }]);
    const none = buildCoachingPrompts({ ...healthy, avg_kcal_7d: null, meals_7d: '3' }, { now: NOW });
    expect(none[0].message).toBe('Missing calories: meals logged without calorie totals.');
  });

  it('missing or null targets never throw and never invent a target', () => {
    expect(() => buildCoachingPrompts({}, { now: NOW })).not.toThrow();
    expect(() => buildCoachingPrompts(null)).not.toThrow();
    expect(buildCoachingPrompts(null)).toEqual([]);
    const c = { ...healthy, target_protein: null, target_calories: 0, avg_protein_7d: 10, avg_kcal_7d: 10, targets: null };
    expect(buildCoachingPrompts(c, { now: NOW })).toEqual([]);
  });

  it('caps at 3 and has no duplicates', () => {
    const bad = { avg_protein_7d: 10, target_protein: 150, compliance_7d: 0, last_logged: '2026-12-01', avg_kcal_7d: 100, target_calories: 2400 };
    const out = buildCoachingPrompts(bad, { now: NOW });
    expect(out).toHaveLength(3);
    expect(new Set(out.map((p) => p.code)).size).toBe(3);
  });

  it('copy hygiene', () => {
    const bad = { avg_protein_7d: 10, target_protein: 150, compliance_7d: 0, last_logged: '2026-12-01', avg_kcal_7d: 100, target_calories: 2400 };
    const all = JSON.stringify(buildCoachingPrompts(bad, { now: NOW }));
    expect(all).not.toMatch(/[–—‘’“”]/);
    expect(all).not.toMatch(/budget|cheap|saving|special/i);
  });

  it('daysSince', () => {
    expect(daysSince(new Date('2026-12-24T00:00:00Z'), NOW)).toBe(0);
    expect(daysSince('2026-12-22', NOW)).toBe(2);
    expect(daysSince('nope', NOW)).toBeNull();
  });

  it('attachMetrics adds prompts and a last_logged fallback', () => {
    const rows = attachMetrics([{ id: 'a', name: 'A' }], [], [], NOW, [{ user_id: 'a', date: new Date('2026-12-24T00:00:00Z') }]);
    expect(rows[0].last_logged).toEqual(new Date('2026-12-24T00:00:00Z'));
    expect(Array.isArray(rows[0].coaching_prompts)).toBe(true);
    const empty = attachMetrics([{ id: 'b' }], [], [], NOW, []);
    expect(empty[0].coaching_prompts[0].code).toBe('no_logs');
  });
});

describe('coach weekly brief', () => {
  it('lastLoggedText formats every real shape and only says no logs when unreadable', () => {
    expect(brief.lastLoggedText(new Date('2026-12-24T00:00:00Z'))).toBe('2026-12-24');
    expect(brief.lastLoggedText('2026-12-24')).toBe('2026-12-24');
    expect(brief.lastLoggedText('2026-12-24T00:00:00.000Z')).toBe('2026-12-24');
    expect(brief.lastLoggedText(null)).toBe('No logs yet');
    expect(brief.lastLoggedText(undefined)).toBe('No logs yet');
    expect(brief.lastLoggedText('')).toBe('No logs yet');
    expect(brief.lastLoggedText('garbage')).toBe('No logs yet');
  });

  it('never says no logs when days were logged', () => {
    const b = brief.buildCoachBrief({ coach: { id: 'c' }, clients: [{ name: 'A', compliance_7d: 43, log_streak: 2 }], now: NOW, unsubscribeUrl: UNSUB });
    expect(b.text).not.toMatch(/No logs yet/);
    expect(b.text).toMatch(/Last logged: In the last 7 days/);
  });

  it('renders prompts in text and html, escaped', () => {
    const client = {
      name: 'A', compliance_7d: 100, last_logged: '2026-12-24',
      coaching_prompts: [{ code: 'x', message: '<script>alert(1)</script> & "q"' }],
    };
    const b = brief.buildCoachBrief({ coach: { id: 'c' }, clients: [client], now: NOW, unsubscribeUrl: UNSUB });
    expect(b.text).toContain('Prompt: <script>alert(1)</script> & "q"');
    expect(b.html).not.toContain('<script>alert(1)</script>');
    expect(b.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot;');
  });

  it('computes prompts when the row has none attached, and omits the block for a healthy client', () => {
    const low = brief.buildCoachBrief({ coach: { id: 'c' }, clients: [{ name: 'A', compliance_7d: 14, last_logged: '2026-12-24' }], now: NOW, unsubscribeUrl: UNSUB });
    expect(low.text).toMatch(/Prompt: Skipping logs/);
    const ok = brief.buildCoachBrief({ coach: { id: 'c' }, clients: [{ name: 'A', ...healthy }], now: NOW, unsubscribeUrl: UNSUB });
    expect(ok.text).not.toMatch(/Prompt:/);
    expect(ok.html).not.toMatch(/data-label="Prompts"/);
  });

  it('stays dry run', () => {
    expect(brief.DRY_RUN).toBe(true);
  });
});

describe('S-1 brief preferences auth', () => {
  function appFor(decoded, rows) {
    const app = express();
    app.use(express.json());
    app.use('/api/coach', createCoachBriefPrefsRouter({
      requireAuthUser: () => decoded,
      getPool: () => ({ query: async () => ({ rows }) }),
    }));
    return app;
  }
  const ok = { userId: 'u1' };

  it('accepts a plain session and rejects preview or purpose tokens', async () => {
    await request(appFor(ok, [{ settings: {} }])).get('/api/coach/brief-preferences').expect(200);
    for (const bad of [{ userId: 'u1', preview: true }, { userId: 'u1', p: 'reset' }, { userId: 'u1', p: 'unsub' }]) {
      await request(appFor(bad, [{ settings: {} }])).get('/api/coach/brief-preferences').expect(401);
      await request(appFor(bad, [{ id: 'u1' }])).put('/api/coach/brief-preferences').send({ coachBriefOptOut: true }).expect(401);
    }
  });

  it('401 when the user row is missing', async () => {
    await request(appFor(ok, [])).get('/api/coach/brief-preferences').expect(401);
    await request(appFor(ok, [])).put('/api/coach/brief-preferences').send({ coachBriefOptOut: true }).expect(401);
  });
});

describe('S-2 unsubscribe URL allowlist', () => {
  it('allows only the FitMunch hosts over https', () => {
    expect(sink.validateUnsubscribeUrl('https://www.fitmunch.com.au/u?token=x').ok).toBe(true);
    expect(sink.validateUnsubscribeUrl('https://fitmunch.com.au/u?token=x').ok).toBe(true);
    for (const bad of [
      'https://evil.example/u?token=x',
      'https://fitmunch.com.au.evil.io/u?token=x',
      'https://user@www.fitmunch.com.au/u?token=x',
      'https://user:pw@www.fitmunch.com.au/u',
      'https://evil.io@www.fitmunch.com.au/u',
      'https://www.fitmunch.com.au@evil.io/u',
      'https://WWW.fitmunch.com.au/u',
      'https://www.fitmunch.com.au:8443/u',
      'http://www.fitmunch.com.au/u',
      'javascript:alert(1)',
      '',
      null,
    ]) expect(sink.validateUnsubscribeUrl(bad).ok).toBe(false);
  });

  it('can require a token', () => {
    expect(sink.validateUnsubscribeUrl('https://www.fitmunch.com.au/u', { requireToken: true }).ok).toBe(false);
    expect(sink.validateUnsubscribeUrl('https://www.fitmunch.com.au/u?token=', { requireToken: true }).ok).toBe(false);
    expect(sink.validateUnsubscribeUrl('https://www.fitmunch.com.au/u?token=abc', { requireToken: true }).ok).toBe(true);
  });
});

describe('S-3 suppression fails closed', () => {
  it('missing or non-object rows block', () => {
    for (const row of [null, undefined, 'x', 5, []]) {
      const r = sink.checkSuppression(row);
      expect(r.globalBlocked).toBe(true);
      expect(r.coachBriefBlocked).toBe(true);
      expect(r.briefBlocked).toBe(true);
      expect(r.reason).toBe('missing_user_row');
    }
  });

  it('string true, 1 and "1" count as set', () => {
    for (const v of ['true', 'TRUE', ' True ', 1, '1']) {
      expect(sink.checkSuppression({ settings: { unsubscribed: v } }).globalBlocked).toBe(true);
      expect(sink.checkSuppression({ settings: { coachBriefOptOut: v } }).coachBriefBlocked).toBe(true);
      expect(sink.checkSuppression({ suppressed: v, settings: {} }).globalBlocked).toBe(true);
    }
    expect(sink.checkSuppression({ settings: {} }).coachBriefBlocked).toBe(false);
    expect(sink.checkSuppression({ settings: { unsubscribed: 'false' } }).globalBlocked).toBe(false);
  });
});

describe('S-4 listDryRunSink', () => {
  it('returns an empty array and logs a generic error on a DB error', async () => {
    const db = { query: async () => { throw new Error('connection refused to 10.0.0.1'); } };
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const out = await sink.listDryRunSink(db, { kind: 'k' });
    expect(out).toEqual([]);
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(/10\.0\.0\.1/);
    spy.mockRestore();
  });

  it('still returns an array on success', async () => {
    const db = { query: async () => ({ rows: [{ id: 1 }] }) };
    expect(await sink.listDryRunSink(db)).toEqual([{ id: 1 }]);
  });
});
