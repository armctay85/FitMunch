/**
 * @jest-environment jsdom
 */
'use strict';
// RG-ONB-2: success.html no-data state when the session lookup fails or is absent.
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const HTML = fs.readFileSync(path.join(__dirname, 'public', 'success.html'), 'utf8');
const LOGIN = fs.readFileSync(path.join(__dirname, 'public', 'login.html'), 'utf8');

// Every mocked fetch settles through promises only, so draining the microtask
// queue is enough. No wall-clock timers.
async function flush() {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}

function load(sessionFetch, query = '?session_id=cs_test_bad') {
  const calls = [];
  const dom = new JSDOM(HTML, {
    url: 'https://www.fitmunch.com.au/success.html' + query,
    runScripts: 'dangerously',
    beforeParse(win) {
      win.fetch = (url) => {
        calls.push(String(url));
        if (String(url).indexOf('/api/checkout/session') === 0) return sessionFetch();
        return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
      };
    },
  });
  return { doc: dom.window.document, calls };
}

const visible = (doc, id) => doc.getElementById(id).style.display !== 'none';

function expectNoData(doc, title) {
  expect(doc.getElementById('successTitle').textContent).toBe(title);
  expect(doc.body.textContent.indexOf('Confirming your card')).toBe(-1);
  expect(visible(doc, 'content')).toBe(true);
  expect(visible(doc, 'loading')).toBe(false);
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
    const { doc } = load(() => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }));
    await flush();
    expectNoData(doc, 'We could not load your checkout details');
  });

  it('shows the same state when the lookup throws', async () => {
    const { doc } = load(() => Promise.reject(new Error('network down')));
    await flush();
    expectNoData(doc, 'We could not load your checkout details');
  });

  it('keeps the normal trial view when the lookup succeeds', async () => {
    const { doc } = load(() => Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ plan: 'premium', trial: true, guestCheckout: false, cardSetup: true }),
    }));
    await flush();
    expect(doc.getElementById('successTitle').textContent).toBe('Your trial has started.');
    expect(visible(doc, 'lookupFailed')).toBe(false);
    expect(visible(doc, 'trialBlock')).toBe(true);
  });
});

describe('success.html without a session_id', () => {
  it('makes no lookup and shows a safe neutral state with no trial claim', async () => {
    const { doc, calls } = load(() => { throw new Error('must not be called'); }, '');
    await flush();
    expect(calls).toEqual([]);
    expectNoData(doc, 'No checkout to show here');
    expect(doc.body.textContent).not.toMatch(/No session ID found/);
    expect(doc.getElementById('successSub').textContent).toMatch(/Nothing is charged/);
    expect(doc.getElementById('lookupFailed').textContent).not.toMatch(/trial has started/i);
  });

  it('treats an empty session_id the same way', async () => {
    const { doc, calls } = load(() => { throw new Error('must not be called'); }, '?session_id=');
    await flush();
    expect(calls).toEqual([]);
    expectNoData(doc, 'No checkout to show here');
  });
});

describe('success.html sign-in anchors', () => {
  it('login.html handles the #login and #new-link anchors that success.html links to', () => {
    expect(LOGIN).toContain("window.location.hash === '#login'");
    expect(LOGIN).toContain("window.location.hash === '#new-link'");
  });
});
