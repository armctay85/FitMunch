'use strict';
// RG-ONB-1: coach-upgrade.html return states (cancelled and started).
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const HTML = fs.readFileSync(path.join(__dirname, 'public', 'coach-upgrade.html'), 'utf8');

function load(query, tier, withToken = true) {
  const calls = [];
  const dom = new JSDOM(HTML, {
    url: 'https://www.fitmunch.com.au/coach/upgrade' + query,
    runScripts: 'dangerously',
    beforeParse(win) {
      if (withToken) win.localStorage.setItem('fm_token', 'test-token');
      win.fetch = (url) => {
        calls.push(String(url));
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ success: true, tier }),
        });
      };
    },
  });
  return { dom, calls, doc: dom.window.document };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const shown = (doc, id) => !doc.getElementById(id).hidden;

describe('coach-upgrade return states', () => {
  it('checkout=cancelled hides #prompt and shows a no-charge message', async () => {
    const { doc, calls } = load('?checkout=cancelled', 'trial');
    await tick();
    expect(shown(doc, 'prompt')).toBe(false);
    expect(shown(doc, 'started')).toBe(false);
    expect(shown(doc, 'cancelled')).toBe(true);
    expect(doc.getElementById('cancelled').textContent).toMatch(/not been charged/i);
    expect(calls).toEqual([]);
  });

  it('checkout=started shows trial copy only when billing-status tier is trial', async () => {
    const trial = load('?checkout=started', 'trial');
    await tick();
    expect(trial.calls).toEqual(['/api/coach/billing-status']);
    expect(shown(trial.doc, 'prompt')).toBe(false);
    expect(shown(trial.doc, 'started')).toBe(true);
    expect(shown(trial.doc, 'started-neutral')).toBe(false);

    const active = load('?checkout=started', 'active');
    await tick();
    expect(shown(active.doc, 'started')).toBe(false);
    expect(shown(active.doc, 'prompt')).toBe(false);
    expect(shown(active.doc, 'started-neutral')).toBe(true);
    expect(active.doc.getElementById('neutral-title').textContent).toMatch(/active/i);

    const signedOut = load('?checkout=started', 'trial', false);
    await tick();
    expect(shown(signedOut.doc, 'started')).toBe(false);
    expect(shown(signedOut.doc, 'started-neutral')).toBe(true);
  });

  it('with no checkout param the roster-full prompt is unchanged', () => {
    const { doc } = load('', 'trial');
    expect(shown(doc, 'prompt')).toBe(true);
    expect(shown(doc, 'cancelled')).toBe(false);
    expect(shown(doc, 'started')).toBe(false);
  });
});
