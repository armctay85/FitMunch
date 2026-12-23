/**
 * FM-27: coach roster metrics (pure lib) and the roster row rendering.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { computeClientMetrics, attachMetrics } = require('./lib/coach-roster-metrics');
const { sydneyDay } = require('./lib/review-window');

// 2026-12-23 12:00 UTC is 23:00 on 23 Dec in Sydney (AEDT).
const NOW = new Date('2026-12-23T12:00:00Z');

function dayStr(offset) {
  const [y, m, d] = sydneyDay(NOW).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - offset)).toISOString().slice(0, 10);
}
const meal = (offset, calories, protein = 0) => ({ date: new Date(`${dayStr(offset)}T00:00:00Z`), calories, protein });

describe('computeClientMetrics', () => {
  it('returns zero and null fallbacks with no logs and no targets', () => {
    expect(computeClientMetrics([], {}, NOW)).toEqual({
      compliance_7d: 0, log_streak: 0, macro_compliance_7d: null, avg_kcal_7d: null,
      avg_protein_7d: null, target_calories: null, target_protein: null, kcal_trend: null,
    });
    expect(computeClientMetrics(undefined, undefined, NOW).compliance_7d).toBe(0);
  });

  it('compliance is distinct Sydney days over 7, rounded', () => {
    const meals = [0, 0, 1, 2, 4, 5].map((o) => meal(o, 500));
    const m = computeClientMetrics(meals, {}, NOW);
    expect(m.compliance_7d).toBe(71); // 5 of 7 days
    expect(computeClientMetrics([0, 1, 2, 3, 4, 5, 6].map((o) => meal(o, 1)), {}, NOW).compliance_7d).toBe(100);
  });

  it('uses the Sydney day, not the UTC day', () => {
    // 23:30 UTC on 22 Dec is already 23 Dec in Sydney.
    const m = computeClientMetrics([{ date: new Date('2026-12-22T23:30:00Z'), calories: 400 }], {}, NOW);
    expect(m.log_streak).toBe(1);
  });

  it('streak counts back from today, or from yesterday when today is empty', () => {
    expect(computeClientMetrics([0, 1, 2].map((o) => meal(o, 1)), {}, NOW).log_streak).toBe(3);
    expect(computeClientMetrics([1, 2].map((o) => meal(o, 1)), {}, NOW).log_streak).toBe(2);
    expect(computeClientMetrics([0, 1, 3].map((o) => meal(o, 1)), {}, NOW).log_streak).toBe(2);
    expect(computeClientMetrics([2, 3].map((o) => meal(o, 1)), {}, NOW).log_streak).toBe(0);
  });

  it('macro compliance is the share of logged days within 10% of target', () => {
    const meals = [meal(0, 1000), meal(0, 1000), meal(1, 2100), meal(2, 1500), meal(3, 1790)];
    const m = computeClientMetrics(meals, { target_calories: 2000, target_protein: 150 }, NOW);
    // totals: 2000 ok, 2100 ok, 1500 no, 1790 no (210 below target, the band is 200)
    expect(m.macro_compliance_7d).toBe(50);
    expect(m.target_calories).toBe(2000);
    expect(m.target_protein).toBe(150);
  });

  it('macro compliance is null without a target or without logs', () => {
    expect(computeClientMetrics([meal(0, 2000)], {}, NOW).macro_compliance_7d).toBeNull();
    expect(computeClientMetrics([meal(0, 2000)], { target_calories: null }, NOW).macro_compliance_7d).toBeNull();
    expect(computeClientMetrics([], { target_calories: 2000 }, NOW).macro_compliance_7d).toBeNull();
  });

  it('averages per logged day', () => {
    const m = computeClientMetrics([meal(0, 1000, 50), meal(0, 500, 30), meal(2, 1700, 100)], {}, NOW);
    expect(m.avg_kcal_7d).toBe(1600);
    expect(m.avg_protein_7d).toBe(90);
  });

  it('trend compares the last 7 days with the 7 before', () => {
    expect(computeClientMetrics([meal(0, 2400), meal(8, 2000)], {}, NOW).kcal_trend).toBe('up');
    expect(computeClientMetrics([meal(0, 1600), meal(8, 2000)], {}, NOW).kcal_trend).toBe('down');
    expect(computeClientMetrics([meal(0, 2020), meal(8, 2000)], {}, NOW).kcal_trend).toBe('flat');
    expect(computeClientMetrics([meal(0, 2400)], {}, NOW).kcal_trend).toBeNull();
    expect(computeClientMetrics([meal(8, 2000)], {}, NOW).kcal_trend).toBeNull();
  });

  it('ignores bad rows', () => {
    const m = computeClientMetrics([{ date: 'nope', calories: 5 }, null, { date: meal(0, 1).date, calories: 'x' }], {}, NOW);
    expect(m.compliance_7d).toBe(14);
  });
});

describe('attachMetrics', () => {
  it('keeps existing fields and batches rows per client', () => {
    const clients = [{ id: 'a', name: 'A', meals_7d: '3', workouts_7d: '1', last_logged: null, last_progress: null }, { id: 'b', name: 'B' }];
    const meals = [{ user_id: 'a', ...meal(0, 2000) }];
    const out = attachMetrics(clients, meals, [{ user_id: 'a', target_calories: 2000, target_protein: null }], NOW);
    expect(out[0]).toMatchObject({ id: 'a', meals_7d: '3', workouts_7d: '1', compliance_7d: 14, log_streak: 1, macro_compliance_7d: 100, target_calories: 2000, target_protein: null });
    expect(out[1]).toMatchObject({ id: 'b', compliance_7d: 0, log_streak: 0, macro_compliance_7d: null });
  });

  it('coach preview rows carry the new fields', () => {
    const rows = require('./lib/coach-store').previewClientRows();
    for (const k of ['compliance_7d', 'log_streak', 'macro_compliance_7d', 'avg_kcal_7d', 'avg_protein_7d', 'target_calories', 'target_protein', 'kcal_trend']) {
      expect(rows[0]).toHaveProperty(k);
    }
    expect(rows[0].meals_7d).toBe(4);
  });
});

// ── roster UI: pull the real functions out of public/app.html ───────────────
const html = fs.readFileSync(path.join(__dirname, 'public', 'app.html'), 'utf8');
function extractFn(name) {
  const start = html.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`missing ${name}`);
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

function renderRoster(clients) {
  const el = { innerHTML: '' };
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const src = ['renderClientList'].map(extractFn).join('\n');
  // eslint-disable-next-line no-new-func
  const fn = new Function('document', 'escapeHtml', 'timeAgo', 'clientColor', 'initials', `${src}\nreturn renderClientList;`);
  fn({ getElementById: () => el }, escapeHtml, (t) => (t ? '1d ago' : 'Never'), () => '#000', (n) => String(n)[0], )(clients, 'x');
  return el.innerHTML;
}

describe('roster UI', () => {
  it('shows the four labelled metrics with real values', () => {
    const out = renderRoster([{
      id: 'c1', name: 'Sam', email: 's@example.com', phase: 'cut', meals_7d: 9, workouts_7d: 2,
      last_logged: '2026-12-23T00:00:00.000Z', compliance_7d: 71, log_streak: 3, macro_compliance_7d: 82,
      avg_kcal_7d: 1950, target_calories: 2000, kcal_trend: 'down',
    }]);
    for (const label of ['Compliance', 'Log streak', 'Macro trend', 'Last logged', 'Meals/7d', 'Sessions']) expect(out).toContain(label);
    expect(out).toContain('71%');
    expect(out).toContain('3 days');
    expect(out).toContain('82% on target');
    expect(out).toContain('1950 / 2000 kcal');
    expect(out).toContain('Trending down');
    expect(out).toContain('23 Dec');
  });

  it('shows dashes or No data for nulls and never throws', () => {
    const out = renderRoster([{ id: 'c2', name: 'New', email: 'n@example.com', last_logged: null }]);
    expect(out).toContain('No data');
    expect(out).toContain('Macro trend');
    expect(out).toContain('Log streak');
    expect(out).not.toMatch(/undefined|null|NaN/);
  });

  it('escapes client names', () => {
    const out = renderRoster([{ id: 'c3', name: '<img src=x onerror=alert(1)>', email: 'e@example.com' }]);
    expect(out).not.toContain('<img');
  });

  describe('Last logged relative label (calendar days, Sydney today)', () => {
    const lastCell = (iso, now) => {
      jest.useFakeTimers().setSystemTime(new Date(now));
      try {
        const out = renderRoster([{ id: 'x', name: 'Sam', email: 's@example.com', last_logged: iso }]);
        return out.slice(out.indexOf('c-last'));
      } finally { jest.useRealTimers(); }
    };
    const early = '2026-12-23T09:30:00+11:00';
    const late = '2026-12-23T14:00:00+11:00';

    it.each(['2026-12-23T00:00:00Z', '2026-12-23'])('today (%s) before 11:00 AEDT is 23 Dec / Today', (v) => {
      const c = lastCell(v, early);
      expect(c).toContain('23 Dec');
      expect(c).toContain('>Today<');
      expect(c).not.toContain('1d ago');
      expect(c).not.toMatch(/-\d/);
    });

    it('yesterday before 11:00 AEDT is 22 Dec / Yesterday', () => {
      const c = lastCell('2026-12-22T00:00:00Z', early);
      expect(c).toContain('22 Dec');
      expect(c).toContain('>Yesterday<');
      expect(c).not.toContain('>Today<');
      expect(c).not.toContain('1d ago');
    });

    it('older dates use Nd ago', () => {
      const c = lastCell('2026-12-19T00:00:00Z', early);
      expect(c).toContain('19 Dec');
      expect(c).toContain('>4d ago<');
    });

    it('after 11:00 AEDT today is Today and yesterday is Yesterday', () => {
      expect(lastCell('2026-12-23T00:00:00Z', late)).toContain('>Today<');
      const y = lastCell('2026-12-22T00:00:00Z', late);
      expect(y).toContain('>Yesterday<');
      expect(y).not.toContain('>Today<');
    });

    it('null is Never', () => {
      expect(lastCell(null, early)).toContain('>Never<');
    });
  });

  it('keeps the macro value on one line', () => {
    expect(html).toMatch(/\.c-macro \.c-stat-v\{white-space:nowrap\}/);
  });

  it('wraps stats so narrow screens do not scroll sideways', () => {
    expect(html).toMatch(/\.c-stats\{[^}]*flex-wrap:wrap/);
    expect(html).toMatch(/max-width: 480px[\s\S]*?\.client-row\{flex-wrap:wrap\}/);
  });
});
