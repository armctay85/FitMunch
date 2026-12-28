'use strict';
const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf8');

describe('FM quick wins', () => {
  test('app progress delta colours meet AA contrast', () => {
    const html = read('public/app.html');
    expect(html).not.toMatch(/delta<=0\?'#22c55e':'#ef4444'/i);
    expect(html).toMatch(/delta<=0\?'#166534':'#B91C1C'/);
  });
  test('onboarding selector does not force consent', () => {
    const src = read('lib/onboarding-emails.js');
    expect(src).not.toMatch(/emailConsent:\s*true\s*\}\)/);
    expect(src).toMatch(/emailBlockReason\(user\)/);
    expect(src).toMatch(/const DRY_RUN = true;/);
  });
  test('non-consenting users are never queued', () => {
    const o = require('./lib/onboarding-emails');
    const NOW = Date.parse('2026-06-15T01:00:00.000Z');
    const base = { email: 'a@example.com', createdAt: '2026-06-13T23:00:00.000Z' };
    const r = o.selectDueOnboarding([
      { ...base, id: '1', settings: {} },
      { ...base, id: '2', settings: { emailConsent: 'true' } },
      { ...base, id: '3', settings: { emailConsent: true } },
    ], NOW);
    expect(r.due.map((d) => d.userId)).toEqual(['3']);
    expect(r.skipped.map((s) => s.reason)).toEqual(['no_consent', 'no_consent']);
  });
});
