/**
 * @jest-environment jsdom
 */
'use strict';
// RG-ONB-1: coach-upgrade.html return states (cancelled and started).
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const HTML = fs.readFileSync(path.join(__dirname, 'public', 'coach-upgrade.html'), 'utf8');

// Every mocked fetch settles through promises only, so draining the microtask
// queue is enough. No wall-clock timers.
async function flush() {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}

// mode: 'ok' (default) | 'http500' | 'throw'
function load(query, tier, withToken = true, mode = 'ok') {
  const calls = [];
  const dom = new JSDOM(HTML, {
    url: 'https://www.fitmunch.com.au/coach/upgrade' + query,
    runScripts: 'dangerously',
    beforeParse(win) {
      if (withToken) win.localStorage.setItem('fm_token', 'test-token');
      win.fetch = (url) => {
        calls.push(String(url));
        if (mode === 'throw') return Promise.reject(new Error('network down'));
        if (mode === 'http500') {
          return Promise.resolve({
            ok: false,
            status: 500,
            json: () => Promise.resolve({ success: false, error: 'Could not load billing.' }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ success: true, tier }),
        });
      };
    },
  });
  return { dom, calls, doc: dom.window.document };
}

const shown = (doc, id) => !doc.getElementById(id).hidden;

function expectNeutral(doc) {
  expect(shown(doc, 'prompt')).toBe(false);
  expect(shown(doc, 'started')).toBe(false);
  expect(shown(doc, 'cancelled')).toBe(false);
  expect(shown(doc, 'started-neutral')).toBe(true);
  expect(doc.getElementById('neutral-title').textContent).toBe('We are confirming your Coach plan');
  expect(doc.getElementById('started-neutral').textContent).not.toMatch(/14-day Coach trial/i);
  expect(doc.getElementById('started-neutral').textContent).not.toMatch(/takes a moment/i);
  expect(doc.getElementById('neutral-body').textContent).toMatch(/Billing/);
}

describe('coach-upgrade return states', () => {
  it('checkout=cancelled hides #prompt and shows a no-charge message', async () => {
    const { doc, calls } = load('?checkout=cancelled', 'trial');
    await flush();
    expect(shown(doc, 'prompt')).toBe(false);
    expect(shown(doc, 'started')).toBe(false);
    expect(shown(doc, 'cancelled')).toBe(true);
    expect(doc.getElementById('cancelled').textContent).toMatch(/not been charged/i);
    expect(calls).toEqual([]);
  });

  it('checkout=started shows trial copy only when billing-status tier is trial', async () => {
    const trial = load('?checkout=started', 'trial');
    await flush();
    expect(trial.calls).toEqual(['/api/coach/billing-status']);
    expect(shown(trial.doc, 'prompt')).toBe(false);
    expect(shown(trial.doc, 'started')).toBe(true);
    expect(shown(trial.doc, 'started-neutral')).toBe(false);

    const active = load('?checkout=started', 'active');
    await flush();
    expect(shown(active.doc, 'started')).toBe(false);
    expect(shown(active.doc, 'prompt')).toBe(false);
    expect(shown(active.doc, 'started-neutral')).toBe(true);
    expect(active.doc.getElementById('neutral-title').textContent).toMatch(/active/i);

    const signedOut = load('?checkout=started', 'trial', false);
    await flush();
    expect(signedOut.calls).toEqual([]);
    expect(shown(signedOut.doc, 'started')).toBe(false);
    expect(shown(signedOut.doc, 'started-neutral')).toBe(true);
  });

  it('stays neutral when billing-status returns a non-OK response (500)', async () => {
    const { doc, calls } = load('?checkout=started', 'trial', true, 'http500');
    await flush();
    expect(calls).toEqual(['/api/coach/billing-status']);
    expectNeutral(doc);
  });

  it('stays neutral when billing-status throws a network error', async () => {
    const { doc, calls } = load('?checkout=started', 'trial', true, 'throw');
    await flush();
    expect(calls).toEqual(['/api/coach/billing-status']);
    expectNeutral(doc);
  });

  it.each(['free', 'past_due', 'cancelled'])('stays neutral when tier is %s', async (tier) => {
    const { doc, calls } = load('?checkout=started', tier);
    await flush();
    expect(calls).toEqual(['/api/coach/billing-status']);
    expectNeutral(doc);
  });

  it('with no checkout param the roster-full prompt is unchanged', async () => {
    const { doc, calls } = load('', 'trial');
    await flush();
    expect(calls).toEqual([]);
    expect(shown(doc, 'prompt')).toBe(true);
    expect(shown(doc, 'cancelled')).toBe(false);
    expect(shown(doc, 'started')).toBe(false);
  });

  it('links only to anchors and pages that exist', () => {
    const { doc } = load('?checkout=cancelled', 'trial');
    const hrefs = Array.from(doc.querySelectorAll('a')).map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/coach.html');
    expect(fs.existsSync(path.join(__dirname, 'public', 'coach.html'))).toBe(true);
    expect(HTML).toContain("'/login.html?plan=coach-79#register'");
  });
});
