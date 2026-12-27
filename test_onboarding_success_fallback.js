'use strict';
// RG-ONB-2: success.html no-data state when the session lookup fails.
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const HTML = fs.readFileSync(path.join(__dirname, 'public', 'success.html'), 'utf8');

function load(sessionFetch) {
  const dom = new JSDOM(HTML, {
    url: 'https://www.fitmunch.com.au/success.html?session_id=cs_test_bad',
    runScripts: 'dangerously',
    beforeParse(win) {
      win.fetch = (url) => {
        if (String(url).indexOf('/api/checkout/session') === 0) return sessionFetch();
        return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
      };
    },
  });
  return dom.window.document;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 50));
const visible = (doc, id) => doc.getElementById(id).style.display !== 'none';

function expectFallback(doc) {
  expect(doc.getElementById('successTitle').textContent).toBe('We could not load your checkout details');
  expect(doc.body.textContent.indexOf('Confirming your card')).toBe(-1);
  expect(visible(doc, 'content')).toBe(true);
  expect(visible(doc, 'lookupFailed')).toBe(true);
  expect(visible(doc, 'trialBlock')).toBe(false);
  expect(visible(doc, 'welcomeNote')).toBe(false);
  expect(visible(doc, 'claimBlock')).toBe(false);
  expect(visible(doc, 'successActions')).toBe(false);
  expect(doc.getElementById('failSignIn').getAttribute('href')).toBe('/login.html#login');
  expect(doc.getElementById('failNewLink').getAttribute('href')).toBe('/login.html#new-link');
}

describe('success.html lookup failure', () => {
  it('replaces the Confirming your card title and trial block when /api/checkout/session is 404', async () => {
    const doc = load(() => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }));
    await tick();
    expectFallback(doc);
  });

  it('shows the same state when the lookup throws', async () => {
    const doc = load(() => Promise.reject(new Error('network down')));
    await tick();
    expectFallback(doc);
  });

  it('keeps the normal trial view when the lookup succeeds', async () => {
    const doc = load(() => Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ plan: 'premium', trial: true, guestCheckout: false, cardSetup: true }),
    }));
    await tick();
    expect(doc.getElementById('successTitle').textContent).toBe('Your trial has started.');
    expect(visible(doc, 'lookupFailed')).toBe(false);
    expect(visible(doc, 'trialBlock')).toBe(true);
  });
});
