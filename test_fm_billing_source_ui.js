/**
 * @jest-environment jsdom
 *
 * Billing-source matrix, rendered controls: the real Billing markup and the real
 * paintBillingSubscriber() run in jsdom for the 8 cases. Flags come from billingSources().
 */
jest.mock('pg', () => ({
  Pool: class {
    query() { return Promise.resolve({ rows: [] }); }
  },
}));

const fs = require('fs');
const path = require('path');
const storage = require('./server/storage.js');
const { CASES } = require('./fm_billing_source_cases');

const html = fs.readFileSync(path.join(__dirname, 'public/app.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/g).join('\n');

function cut(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  const b = src.indexOf(endMarker, a);
  if (a < 0 || b < 0) throw new Error(`marker not found: ${startMarker}`);
  return src.slice(a, b);
}

function paintFor(row) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  document.body.innerHTML = doc.getElementById('view-billing').outerHTML;
  const src = cut(script, 'function paintBillingSubscriber() {', 'const CHAT = {');
  const run = new Function('S', 'trialEndPhrase', `${src}; return paintBillingSubscriber;`);
  const flags = storage.billingSources(row);
  const user = { subscriptionTier: storage.effectiveTier(row), ...flags };
  run({ user }, () => 'Friday 14 November')();
  const shown = (id) => !document.getElementById(id).hidden;
  return {
    manage: shown('billing-manage-row'),
    cancel: shown('billing-manage-row') && !!document.getElementById('billing-cancel-sub'),
    card: shown('billing-update-card'),
    store: shown('billing-appstore-row'),
  };
}

const EXPECTED = {
  ios_only: { manage: false, card: false, store: true },
  ios_old_stripe: { manage: false, card: false, store: true },
  stripe_only: { manage: true, card: true, store: false },
  both: { manage: true, card: true, store: true },
  comped: { manage: false, card: false, store: false },
  free: { manage: false, card: false, store: false },
  past_due: { manage: true, card: true, store: false },
  coach_only: { manage: true, card: true, store: false },
};

describe('rendered Billing controls for the 8 billing sources', () => {
  test.each(Object.keys(CASES))('%s', (name) => {
    const r = paintFor(CASES[name].user);
    expect({ manage: r.manage, card: r.card, store: r.store }).toEqual(EXPECTED[name]);
  });

  test('ios_old_stripe (EQA failing case): Manage in App Store, no Stripe Manage or Cancel', () => {
    paintFor(CASES.ios_old_stripe.user);
    const link = document.getElementById('billing-appstore-manage');
    expect(document.getElementById('billing-appstore-row').hidden).toBe(false);
    expect(link.textContent.trim()).toBe('Manage in App Store');
    expect(link.getAttribute('href')).toBe('https://apps.apple.com/account/subscriptions');
    expect(document.getElementById('billing-manage-row').hidden).toBe(true);
    expect(document.getElementById('billing-update-card').hidden).toBe(true);
  });

  test('both: App Store link and Stripe Manage and Cancel are all present', () => {
    paintFor(CASES.both.user);
    expect(document.getElementById('billing-appstore-row').hidden).toBe(false);
    expect(document.getElementById('billing-manage-row').hidden).toBe(false);
    expect(document.getElementById('billing-cancel-sub').getAttribute('onclick')).toContain('cancelIntent: true');
  });

  test('the App Store link has no underline and keeps the button class', () => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const a = doc.getElementById('billing-appstore-manage');
    expect(a.getAttribute('style')).toMatch(/text-decoration:none/);
    expect(a.className).toBe('btn btn-ghost2');
  });

  test('Update your card starts hidden and is hidden by CSS even with inline display:block', () => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.getElementById('billing-update-card').hasAttribute('hidden')).toBe(true);
    expect(html).toContain('#billing-update-card[hidden]{display:none!important}');
  });
});
