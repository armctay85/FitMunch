'use strict';

/**
 * F5: real UTM capture into fm_attribution, and stored real campaign
 * beating hardcoded CTA UTM defaults on pricing, home and coach pages.
 * Static HTML plus jsdom only. No network, no server.
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const PAGES = ['pricing', 'index', 'coach'];
const BASE = 'https://www.fitmunch.com.au';

function pageHtml(name) {
  return fs.readFileSync(path.join(__dirname, 'public', `${name}.html`), 'utf8');
}

function block(html, name) {
  const start = html.indexOf(`/* fm-attr-${name}:start */`);
  const end = html.indexOf(`/* fm-attr-${name}:end */`);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

// Boot the real page markup without running its own scripts, then run only
// the attribution blocks so the page's fetch and widget code cannot interfere.
function boot(page, query, prepare, referrer, withTrack) {
  const html = pageHtml(page);
  const dom = new JSDOM(html, {
    url: `${BASE}/${page === 'index' ? '' : page}${query || ''}`,
    runScripts: 'outside-only',
    referrer: referrer || 'https://news.example/story',
  });
  const w = dom.window;
  if (prepare) prepare(w);
  w.eval(block(html, 'capture'));
  w.eval(block(html, 'preserve'));
  if (withTrack) {
    // The real deferred beacon script runs after the inline blocks, as in the browser.
    w.fetch = () => Promise.resolve({ ok: true });
    w.navigator.sendBeacon = () => true;
    w.eval(fs.readFileSync(path.join(__dirname, 'public', 'js', 'fm-track.js'), 'utf8'));
  }
  return w;
}

function bootTracked(page, query, prepare) {
  return boot(page, query, prepare, undefined, true);
}

function stored(w, which = 'localStorage') {
  const raw = w[which].getItem('fm_attribution');
  return raw ? JSON.parse(raw) : null;
}

function authLinks(w) {
  return [...w.document.querySelectorAll('a[data-fm-auth]')].map((a) => {
    const u = new URL(a.getAttribute('href'), BASE);
    return { el: a, u };
  });
}

const REAL = '?utm_source=x&utm_medium=social&utm_campaign=drewcci&utm_content=c1&utm_term=t1&ref=abc123';

describe.each(PAGES)('%s.html attribution capture', (page) => {
  it('captures all five utm keys into fm_attribution and ignores ref', () => {
    const w = boot(page, REAL);
    const attr = stored(w);
    expect(attr).toMatchObject({
      utm_source: 'x',
      utm_medium: 'social',
      utm_campaign: 'drewcci',
      utm_content: 'c1',
      utm_term: 't1',
    });
    expect(attr.ref).toBeUndefined();
    expect(typeof attr.ts).toBe('number');
    expect(stored(w, 'sessionStorage')).toEqual(attr);
  });

  it('does not store a ref-only visit or unknown keys', () => {
    const w = boot(page, '?ref=friend7&email=a%40b.com&token=zzz');
    expect(stored(w)).toBeNull();
  });

  it('does not store an email-like value in a whitelisted key', () => {
    const w = boot(page, '?utm_source=ada%40example.com&utm_campaign=ok');
    const attr = stored(w);
    expect(attr.utm_campaign).toBe('ok');
    expect(attr.utm_source).toBeUndefined();
  });

  it('caps every stored value at 80 characters', () => {
    const long = 'a'.repeat(250);
    const w = boot(page, `?utm_source=${long}&utm_campaign=${long}`);
    const attr = stored(w);
    expect(attr.utm_source).toHaveLength(80);
    expect(attr.utm_campaign).toHaveLength(80);
  });

  it('drops values containing a question mark, reset=, token= or claim=', () => {
    const w = boot(page, '?utm_source=a%3Fb&utm_medium=x%20reset%3D1&utm_campaign=token%3Dz&utm_content=claim%3D1&utm_term=ok');
    const attr = stored(w);
    expect(attr.utm_term).toBe('ok');
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content']) expect(attr[k]).toBeUndefined();
  });

  it('strips query and hash from the stored referrer', () => {
    const w = boot(page, '?utm_source=x', null, 'https://news.example/story?a=1&b=2#frag');
    expect(stored(w).referrer).toBe('https://news.example/story');
  });

  it('keeps first-touch utm and does not add anything from a later visit', () => {
    const first = JSON.stringify({ utm_source: 'first', landing: '/', ts: Date.now() });
    const w = boot(page, '?utm_source=second&ref=late1', (win) => {
      win.localStorage.setItem('fm_attribution', first);
    });
    expect(stored(w)).toEqual(JSON.parse(first));
  });

  it('replaces a legacy ref-only record with a later utm visit', () => {
    const w = boot(page, '?utm_source=second', (win) => {
      win.localStorage.setItem('fm_attribution', JSON.stringify({ ref: 'old', landing: '/', ts: Date.now() }));
    });
    const attr = stored(w);
    expect(attr.utm_source).toBe('second');
    expect(attr.ref).toBeUndefined();
  });

  it('ignores a stored record older than 90 days', () => {
    const old = JSON.stringify({ utm_source: 'stale', landing: '/', ts: Date.now() - 91 * 24 * 60 * 60 * 1000 });
    const w = boot(page, '?utm_source=fresh', (win) => {
      win.localStorage.setItem('fm_attribution', old);
    });
    expect(stored(w).utm_source).toBe('fresh');
  });

  it('does not rewrite links from an expired stored record', () => {
    const old = JSON.stringify({ utm_source: 'stale', landing: '/', ts: Date.now() - 91 * 24 * 60 * 60 * 1000 });
    const w = boot(page, '', (win) => {
      win.localStorage.setItem('fm_attribution', old);
    });
    for (const { el } of authLinks(w)) expect(el.href).not.toContain('utm_source=stale');
  });

  it('only writes the 5 utm keys, referrer, landing and ts', () => {
    const allowed = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'referrer', 'landing', 'ts'];
    const w = boot(page, `${REAL}&email=a%40b.com&reset=zzz&foo=bar`);
    const attr = stored(w);
    expect(Object.keys(attr).length).toBeGreaterThan(0);
    for (const k of Object.keys(attr)) expect(allowed).toContain(k);
    const cap = block(pageHtml(page), 'capture');
    expect(cap).not.toMatch(/attr\.ref\b|\bref:|'ref'/);
  });

  it('landing is the pathname only and never includes location.search', () => {
    const w = boot(page, '?utm_source=x&ref=abc123&reset=sekret&foo=bar');
    const attr = stored(w);
    expect(attr.landing).toBe(w.location.pathname);
    expect(attr.landing).not.toContain('?');
    expect(attr.landing).not.toContain('=');
    expect(attr.landing).not.toContain('sekret');
    const cap = block(pageHtml(page), 'capture');
    expect(cap).toContain('attr.landing = location.pathname;');
    expect(cap).not.toMatch(/attr\.landing\s*=[^;]*location\.(search|href|hash)/);
  });

  it('stores nothing when the visit has no whitelisted params', () => {
    const w = boot(page, '?foo=bar');
    expect(stored(w)).toBeNull();
  });

  it('survives blocked storage (try/catch) without throwing', () => {
    expect(() => boot(page, REAL, (win) => {
      const boom = () => { throw new Error('blocked'); };
      Object.defineProperty(win, 'localStorage', { get: boom, configurable: true });
      Object.defineProperty(win, 'sessionStorage', { get: boom, configurable: true });
    })).not.toThrow();
  });

  it('still rewrites links from the URL when storage is blocked', () => {
    const w = boot(page, REAL, (win) => {
      const boom = () => { throw new Error('blocked'); };
      Object.defineProperty(win, 'localStorage', { get: boom, configurable: true });
      Object.defineProperty(win, 'sessionStorage', { get: boom, configurable: true });
    });
    const links = authLinks(w);
    expect(links.length).toBeGreaterThan(0);
    for (const { el } of links) {
      expect(new URL(el.href).searchParams.get('utm_source')).toBe('x');
    }
  });
});

describe.each(PAGES)('%s.html real campaign wins over CTA defaults', (page) => {
  it('rewrites every auth link from the URL', () => {
    const w = boot(page, REAL);
    for (const { el } of authLinks(w)) {
      const u = new URL(el.href);
      expect(u.searchParams.get('utm_source')).toBe('x');
      expect(u.searchParams.get('utm_medium')).toBe('social');
      expect(u.searchParams.get('utm_campaign')).toBe('drewcci');
      expect(u.searchParams.get('ref')).toBeNull();
      expect(u.pathname).toBe('/login.html');
    }
  });

  it('rewrites every auth link from stored attribution when the URL is clean', () => {
    const w = boot(page, '', (win) => {
      win.localStorage.setItem('fm_attribution', JSON.stringify({
        utm_source: 'x', utm_campaign: 'drewcci', landing: '/',
      }));
    });
    for (const { el } of authLinks(w)) {
      const u = new URL(el.href);
      expect(u.searchParams.get('utm_source')).toBe('x');
      expect(u.searchParams.get('utm_campaign')).toBe('drewcci');
      expect(u.searchParams.get('ref')).toBeNull();
      expect(['pricing', 'homepage']).not.toContain(u.searchParams.get('utm_source'));
      // A partial real campaign must not be mixed with default medium values.
      expect(u.searchParams.get('utm_medium')).toBeNull();
    }
  });

  it('uses sessionStorage when localStorage is blocked', () => {
    const w = boot(page, '', (win) => {
      win.sessionStorage.setItem('fm_attribution', JSON.stringify({ utm_source: 'x', utm_campaign: 'drewcci' }));
      Object.defineProperty(win, 'localStorage', {
        get() { throw new Error('blocked'); },
        configurable: true,
      });
    });
    for (const { el } of authLinks(w)) {
      expect(new URL(el.href).searchParams.get('utm_source')).toBe('x');
    }
  });

  it('keeps the plan and the register hash', () => {
    const w = boot(page, REAL);
    for (const { el } of authLinks(w)) {
      const plan = el.getAttribute('data-fm-plan');
      if (plan) expect(new URL(el.href).searchParams.get('plan')).toBe(plan);
      if (el.getAttribute('data-fm-auth') === 'register') expect(new URL(el.href).hash).toBe('#register');
    }
  });
});

describe('hardcoded defaults stay as the no-campaign fallback', () => {
  it('pricing and home keep their default CTA utms when there is no attribution', () => {
    const pricing = boot('pricing', '');
    const hrefs = authLinks(pricing).map(({ el }) => el.getAttribute('href'));
    expect(hrefs.some((h) => h.includes('utm_source=pricing'))).toBe(true);
    const home = boot('index', '');
    expect(authLinks(home).some(({ el }) => el.getAttribute('href').includes('utm_source=homepage'))).toBe(true);
  });

  it('the hardcoded pricing, home links are replaced when a real source arrives', () => {
    const pricing = boot('pricing', '?utm_source=x');
    for (const { el } of authLinks(pricing)) {
      expect(el.href).not.toContain('utm_source=pricing');
      expect(el.href).not.toContain('utm_campaign=premium_trial');
      expect(el.href).not.toContain('utm_campaign=free_signup');
    }
    const home = boot('index', '?utm_source=x');
    for (const { el } of authLinks(home)) {
      expect(el.href).not.toContain('utm_source=homepage');
      expect(el.href).not.toContain('utm_campaign=free_signup');
    }
  });
});

describe('coach.html auth and plan CTAs', () => {
  it('marks both plan CTAs and sign in for attribution', () => {
    const html = pageHtml('coach');
    expect(html).toContain('data-fm-auth="register" data-fm-plan="coach-39" href="/login.html?plan=coach-39#register"');
    expect(html).toContain('data-fm-auth="register" data-fm-plan="coach-79" href="/login.html?plan=coach-79#register"');
    expect(html).toContain('href="/login.html" data-fm-auth="login"');
    // Each trial href appears twice: a top button and a tier-card button. The noscript block stays as the original single pricing link.
    expect(html.split('href="/login.html?plan=coach-39#register"').length - 1).toBe(2);
    expect(html.split('href="/login.html?plan=coach-79#register"').length - 1).toBe(2);
    expect(html).toContain('<noscript><a href="/pricing">See current plans and prices</a></noscript>');
  });

  it('carries fm_attribution onto the coach plan CTAs', () => {
    const w = boot('coach', '', (win) => {
      win.localStorage.setItem('fm_attribution', JSON.stringify({
        utm_source: 'x', utm_medium: 'social', utm_campaign: 'drewcci',
      }));
    });
    const plans = authLinks(w).filter(({ el }) => el.getAttribute('data-fm-plan'));
    expect(plans.map(({ el }) => el.getAttribute('data-fm-plan')).sort()).toEqual(['coach-39', 'coach-39', 'coach-79', 'coach-79']);
    for (const { el } of plans) {
      const u = new URL(el.href);
      expect(u.searchParams.get('plan')).toBe(el.getAttribute('data-fm-plan'));
      expect(u.searchParams.get('utm_source')).toBe('x');
      expect(u.searchParams.get('utm_campaign')).toBe('drewcci');
      expect(u.searchParams.get('ref')).toBeNull();
    }
  });
});

describe('static guards on the attribution blocks', () => {
  it.each(PAGES)('%s.html wraps storage access in try/catch and caps at 80', (page) => {
    const html = pageHtml(page);
    const cap = block(html, 'capture');
    const pre = block(html, 'preserve');
    expect(cap).toContain('slice(0, 80)');
    expect(pre).toContain('slice(0, 80)');
    expect(cap).toMatch(/try \{ localStorage\.setItem\('fm_attribution', json\); \} catch \(e\) \{\}/);
    expect(cap).toMatch(/try \{ sessionStorage\.setItem\('fm_attribution', json\); \} catch \(e\) \{\}/);
    expect(cap).toMatch(/try \{\s*var o = JSON\.parse\(window\[name\]\.getItem/);
    expect(pre).toMatch(/try \{\s*var o = JSON\.parse\(window\[name\]\.getItem/);
    expect(cap).not.toContain("'ref'");
    expect(pre).not.toContain("'ref'");
    expect((cap.match(/attr\.landing = location\.pathname;/g) || []).length).toBe(1);
    // The reject list may name reset=, token= and claim=; nothing else may mention them.
    const withoutRejects = (cap + pre).replace(/indexOf\('(reset|token|claim)='\)/g, '');
    expect(withoutRejects).not.toMatch(/email|password|token/i);
  });
});

// R1 follow-up: the deferred fm-track.js does not reject '@', so the inline blocks
// must clean the URL and any stored record before it runs.
const AT = 'jane%40example.com';
const TRACKED = ['index', 'pricing'];

describe.each(TRACKED)('%s.html with the real fm-track.js: @ in a utm value', (page) => {
  it('stores nothing when the only utm value holds an @', () => {
    const w = bootTracked(page, `?utm_source=${AT}`);
    expect(stored(w)).toBeNull();
    expect(stored(w, 'sessionStorage')).toBeNull();
    expect(w.location.search).toBe('');
  });

  it('keeps only the valid utm value in a mixed visit', () => {
    const w = bootTracked(page, `?utm_source=${AT}&utm_campaign=ok`);
    for (const which of ['localStorage', 'sessionStorage']) {
      const attr = stored(w, which);
      expect(attr.utm_campaign).toBe('ok');
      expect(attr.utm_source).toBeUndefined();
      expect(JSON.stringify(attr)).not.toContain('@');
      expect(JSON.stringify(attr)).not.toContain('jane');
    }
    expect(w.location.search).toBe('?utm_campaign=ok');
  });

  it('scrubs a stored record that holds only an @ value, then stores a valid campaign', () => {
    const bad = JSON.stringify({ utm_source: 'jane@example.com', landing: '/', ts: Date.now() });
    const seed = (win) => {
      win.localStorage.setItem('fm_attribution', bad);
      win.sessionStorage.setItem('fm_attribution', bad);
    };
    const none = bootTracked(page, '', seed);
    expect(stored(none)).toBeNull();
    expect(stored(none, 'sessionStorage')).toBeNull();
    const w = bootTracked(page, '?utm_source=good&utm_medium=social', seed);
    for (const which of ['localStorage', 'sessionStorage']) {
      expect(stored(w, which)).toMatchObject({ utm_source: 'good', utm_medium: 'social' });
    }
  });

  it('deletes only the rejected value from a stored record and keeps the rest', () => {
    const w = bootTracked(page, '', (win) => {
      win.localStorage.setItem('fm_attribution', JSON.stringify({
        utm_source: 'jane@example.com', utm_campaign: 'keep', landing: '/', ts: Date.now(),
      }));
    });
    const attr = stored(w);
    expect(attr.utm_campaign).toBe('keep');
    expect(attr.utm_source).toBeUndefined();
  });

  it('keeps other query parameters, repeated keys and the hash when it rewrites the URL', () => {
    const w = boot(page, `?a=1&utm_source=${AT}&b=two%20words&utm_source=ok&utm_term=claim%3D1&c=3#frag`);
    expect(w.location.search).toBe('?a=1&b=two%20words&utm_source=ok&c=3');
    expect(w.location.hash).toBe('#frag');
    expect(w.location.pathname).toBe(page === 'index' ? '/' : `/${page}`);
    expect(stored(w).utm_source).toBe('ok');
  });

  it('does not touch history when every utm value is acceptable', () => {
    let calls = 0;
    const w = boot(page, '?utm_source=x&a=1#h', (win) => {
      const orig = win.history.replaceState.bind(win.history);
      win.history.replaceState = (...args) => { calls += 1; return orig(...args); };
    });
    expect(calls).toBe(0);
    expect(w.location.search).toBe('?utm_source=x&a=1');
  });
});

describe.each(PAGES)('%s.html removes a stored record older than 90 days', (page) => {
  it('drops it from both stores even when the URL has no utm value', () => {
    const old = JSON.stringify({ utm_source: 'stale', landing: '/', ts: Date.now() - 91 * 24 * 60 * 60 * 1000 });
    const w = boot(page, '', (win) => {
      win.localStorage.setItem('fm_attribution', old);
      win.sessionStorage.setItem('fm_attribution', old);
    });
    expect(stored(w)).toBeNull();
    expect(stored(w, 'sessionStorage')).toBeNull();
  });
});

describe('first-scan trial link keeps the visitor campaign', () => {
  const FIRST_SCAN = fs.readFileSync(path.join(__dirname, 'public', 'js', 'fm-first-scan.js'), 'utf8');
  const RESULT = { haulScore: 80, weeklyTotals: { protein: 100 }, itemCount: 3, tonightDinner: { meal: 'Chicken' }, items: [] };

  function scan(query) {
    const w = boot('index', query);
    w.eval(FIRST_SCAN);
    w.FMFirstScan.renderResult(w.document, RESULT);
    return new URL(w.document.querySelector('[data-fs-trial]').href);
  }

  it('re-applies the visitor campaign after the result paints', () => {
    const u = scan('?utm_source=x&utm_campaign=drewcci');
    expect(u.searchParams.get('utm_source')).toBe('x');
    expect(u.searchParams.get('utm_campaign')).toBe('drewcci');
    expect(u.searchParams.get('utm_medium')).toBeNull();
    expect(u.searchParams.get('plan')).toBe('premium');
    expect(u.hash).toBe('#register');
  });

  it('keeps the PREMIUM_HREF default when there is no campaign', () => {
    const u = scan('');
    expect(u.pathname + u.search + u.hash).toBe('/login.html?plan=premium&utm_source=homepage&utm_medium=first_scan&utm_campaign=receipt_demo#register');
  });

  it('keeps the default when the only campaign value holds an @', () => {
    const u = scan(`?utm_source=${AT}`);
    expect(u.searchParams.get('utm_source')).toBe('homepage');
  });

  it('guards access, so a bare window object does not throw', () => {
    const src = FIRST_SCAN;
    expect(src).toMatch(/typeof window\.FMPreserveAuthUtms === 'function'/);
    expect(src.indexOf('trial.href = PREMIUM_HREF;')).toBeLessThan(src.indexOf('window.FMPreserveAuthUtms(trial)'));
  });
});

describe('server and analytics filters drop an @ in a utm value', () => {
  const { sanitizeAnalyticsPayload, sanitizeUrlField } = require('./lib/url-redact');

  it('sanitizeAnalyticsPayload drops an @ utm value and keeps a clean one', () => {
    const out = sanitizeAnalyticsPayload({ utm_source: 'jane@example.com', utm_campaign: 'ok' });
    expect(JSON.stringify(out)).not.toContain('@');
    expect(JSON.stringify(out)).not.toContain('jane');
    expect(JSON.stringify(out)).toContain('ok');
  });

  it('a URL field drops an @ utm value', () => {
    const out = sanitizeUrlField('https://www.fitmunch.com.au/?utm_source=jane%40example.com&utm_campaign=ok');
    expect(out).not.toMatch(/jane|%40|@/);
  });

  it('the register attribution filter rejects @ and claim= values', () => {
    const api = fs.readFileSync(path.join(__dirname, 'api_server.js'), 'utf8');
    const at = api.indexOf("if (UTM_KEYS.includes(k)) {\n            const value = a[k].trim().slice(0, 80);");
    expect(at).toBeGreaterThan(-1);
    const line = api.slice(at, api.indexOf('\n', api.indexOf('clean[k] = value', at)));
    expect(line).toContain("!value.includes('@')");
    expect(line).toMatch(/\/reset=\|token=\|claim=\/i\.test\(value\)/);
    // Run the same expression on real inputs.
    const keep = (value) => !!value && !value.includes('?') && !value.includes('@') && !/reset=|token=|claim=/i.test(value);
    expect(keep('jane@example.com')).toBe(false);
    expect(keep('CLAIM=abc')).toBe(false);
    expect(keep('drewcci')).toBe(true);
  });
});
