'use strict';

/**
 * Checkout return banner in public/app.html. Extracts the real functions and runs
 * them in jsdom. No network.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const appHtml = fs.readFileSync(path.join(__dirname, 'public/app.html'), 'utf8');

function sliceFns() {
  const a = appHtml.indexOf('function trialEndPhrase');
  const b = appHtml.indexOf('function trialDaysLeft');
  const c = appHtml.indexOf('function showCheckoutReturn');
  const d = appHtml.indexOf('async function paintAccountTrial');
  expect(a).toBeGreaterThan(-1);
  expect(c).toBeGreaterThan(a);
  return appHtml.slice(a, b) + '\n' + appHtml.slice(c, d);
}

function banner(kind, sync) {
  const dom = new JSDOM('<div id="checkout-return" hidden></div>', { runScripts: 'outside-only' });
  dom.window.eval(sliceFns() + '\nwindow.__show = showCheckoutReturn;');
  dom.window.eval('window.startCheckout = function () {}; window.openBillingPortal = function () {};');
  dom.window.__show(kind, sync);
  const box = dom.window.document.getElementById('checkout-return');
  const text = box.textContent;
  const hidden = box.hidden;
  dom.window.close();
  return { text, hidden };
}

describe('showCheckoutReturn', () => {
  it('does not claim a started trial when sync returns status none', () => {
    const out = banner('started', { success: true, status: 'none', trialEndsAt: null, synced: true });
    expect(out.hidden).toBe(false);
    expect(out.text).toContain('Still confirming');
    expect(out.text).not.toContain('Your trial has started');
    expect(out.text).not.toContain('Full access is on');
  });

  it('does not claim a started trial when the sync failed', () => {
    const out = banner('started', null);
    expect(out.text).toContain('Still confirming');
    expect(out.text).not.toContain('Your trial has started');
    expect(out.text).not.toContain('Full access is on');
  });

  it('shows the trial end date when sync says trialing', () => {
    const out = banner('started', { status: 'trialing', trialEndsAt: '2027-01-11T13:00:00.000Z' });
    expect(out.text).toContain('Your trial has started.');
    expect(out.text).toContain('Your trial ends on Tuesday 12 January');
    expect(out.text).not.toContain('Still confirming');
  });

  it('prints A$19.99 only for a monthly return', () => {
    const synced = { status: 'trialing', trialEndsAt: '2027-01-11T13:00:00.000Z', billingInterval: 'month' };
    expect(banner('started', synced).text).toContain('A$19.99');
  });

  it('does not print A$19.99 for an annual return', () => {
    const synced = { status: 'trialing', trialEndsAt: '2027-01-11T13:00:00.000Z', billingInterval: 'year' };
    expect(banner('started', synced).text).not.toContain('19.99');
    const unknown = { status: 'trialing', trialEndsAt: '2027-01-11T13:00:00.000Z' };
    expect(banner('started', unknown).text).not.toContain('19.99');
    expect(banner('started', unknown).text).not.toMatch(/A\$[0-9]/);
  });

  it('keeps the paid-state branch working', () => {
    const out = banner('started', { status: 'active', trialEndsAt: null });
    expect(out.text).toContain('Premium is on.');
    expect(out.text).toContain('Your first charge is today.');
    expect(out.text).not.toContain('Your trial has started');
  });

  it('reads billingInterval from the live subscription in server.js', () => {
    const serverSrc = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
    const from = serverSrc.indexOf('function billingIntervalOf(');
    expect(from).toBeGreaterThan(-1);
    const body = serverSrc.slice(from, serverSrc.indexOf('\n}\n', from) + 3);
    const billingIntervalOf = new Function(body + '\nreturn billingIntervalOf;')();
    const sub = (interval) => ({ items: { data: [{ price: { recurring: { interval } } }] } });
    expect(billingIntervalOf(sub('month'))).toBe('month');
    expect(billingIntervalOf(sub('year'))).toBe('year');
    expect(billingIntervalOf(sub('week'))).toBeNull();
    expect(billingIntervalOf(sub(undefined))).toBeNull();
    expect(billingIntervalOf(null)).toBeNull();
    expect(billingIntervalOf({})).toBeNull();
    expect(billingIntervalOf({ items: { data: [] } })).toBeNull();
    expect(billingIntervalOf({ items: {} })).toBeNull();
    expect(serverSrc).toContain('billingInterval = billingIntervalOf(live)');
  });

  it('keeps the cancelled branch working', () => {
    const out = banner('cancelled');
    expect(out.text).toContain('No charge');
  });
});
