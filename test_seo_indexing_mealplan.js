'use strict';
// Indexing hygiene for utility pages and "meal plan australia" recovery.
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, 'public');
const read = (f) => fs.readFileSync(path.join(PUBLIC, f), 'utf8');
const WWW = 'https://www.fitmunch.com.au/';

const EDITED_PUBLIC = [
  'sitemap.xml', 'login-billing.html', 'success.html', 'pricing.html',
  'contact.html', 'support.html', 'terms.html', 'refund.html', 'index.html',
  'weekly-meal-plan-australia.html', 'meal-plan-software-personal-trainers.html',
  'fitmunch-coach-vs-spreadsheets.html',
];
const EDITED_ROOT = ['lib/answer-pages.js', 'test_seo_indexing_mealplan.js'];

describe('sitemap hygiene', () => {
  const xml = read('sitemap.xml');
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

  it('does not list login.html', () => {
    expect(xml).not.toContain('login.html');
  });
  it('has locs and every one uses the www host', () => {
    expect(locs.length).toBeGreaterThan(20);
    for (const loc of locs) expect(loc.startsWith(WWW)).toBe(true);
  });
  it('still lists the four recovery pages', () => {
    for (const s of ['pricing', 'meal-plan-software-personal-trainers', 'fitmunch-coach-vs-spreadsheets', 'weekly-meal-plan-australia']) {
      expect(locs).toContain(WWW + s);
    }
  });
});

describe('utility pages are noindex', () => {
  for (const f of ['login-billing.html', 'success.html']) {
    it(`${f} has robots noindex, nofollow`, () => {
      expect(read(f)).toMatch(/<meta name="robots" content="noindex, nofollow"\s*\/?>/);
    });
  }
  it('login.html is pinned, so noindex is an X-Robots-Tag header from Express and it stays out of the sitemap', async () => {
    const request = require('supertest');
    const app = require('./server');
    const res = await request(app).get('/login.html').expect(200);
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(read('sitemap.xml')).not.toContain('login.html');
  });
  it('vercel.json sends X-Robots-Tag noindex on /login and /login.html only, and Express /login 301 sends it too', async () => {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'vercel.json'), 'utf8'));
    const withTag = cfg.headers.filter((r) => r.headers.some((h) => h.key.toLowerCase() === 'x-robots-tag'));
    expect(withTag.map((r) => r.source).sort()).toEqual(['/login', '/login.html']);
    for (const rule of withTag) {
      const tags = rule.headers.filter((h) => h.key.toLowerCase() === 'x-robots-tag');
      expect(tags).toEqual([{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }]);
    }
    const request = require('supertest');
    const app = require('./server');
    const res = await request(app).get('/login').expect(301);
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
  });
  it('login.html keeps the FM-112 consent checkbox, label and doRegister wiring', () => {
    const html = read('login.html');
    expect(html).toContain('id="reg-email-consent"');
    expect(html).toContain('<label for="reg-email-consent"');
    expect(html).toContain('Email me tips and updates about getting started with FitMunch. You can unsubscribe any time.');
    expect(html).toContain("emailConsent: Boolean(document.getElementById('reg-email-consent')?.checked)");
  });
});

describe('og:url on utility pages', () => {
  for (const slug of ['pricing', 'contact', 'support', 'terms', 'refund']) {
    it(`${slug}.html has a www og:url matching its canonical`, () => {
      const html = read(`${slug}.html`);
      expect(html).toContain(`<meta property="og:url" content="${WWW}${slug}"`);
      expect(html).toContain(`<link rel="canonical" href="${WWW}${slug}"`);
      expect(html).not.toMatch(/og:url" content="https:\/\/fitmunch\.com\.au/);
    });
  }
});

describe('weekly meal plan australia page', () => {
  const html = read('weekly-meal-plan-australia.html');
  it('keeps the exact FM-114 pantry copy', () => {
    expect(html).toContain('<h3>Receipts feed your pantry</h3>');
    expect(html).toContain('<p>Scan a receipt after the shop. FitMunch keeps a pantry from what you bought, so next week starts from what you already have.</p>');
  });
  it('targets "meal plan australia" in title, description, h1 and FAQ', () => {
    expect(html).toMatch(/<title>[^<]*Weekly Meal Plan Australia[^<]*<\/title>/);
    expect(html).toMatch(/<meta name="description" content="[^"]*[Ww]eekly meal plan Australia[^"]*"/);
    expect(html).toMatch(/<h1>[^<]*weekly meal plan[^<]*Australia<\/h1>/);
    expect(html).toContain('What is a weekly meal plan for Australia?');
  });
  it('links to /pricing, the trainer pages and the home page', () => {
    expect(html).toContain('href="/pricing"');
    expect(html).toContain('href="/meal-plan-software-personal-trainers"');
    expect(html).toContain('href="/fitmunch-coach-vs-spreadsheets"');
    expect(html).toContain('href="/"');
  });
  it('its generator data matches the served description', () => {
    const { PAGES } = require('./lib/answer-pages');
    const page = PAGES.find((p) => p.slug === 'weekly-meal-plan-australia');
    expect(html).toContain(`content="${page.description}"`);
    expect(page.description.length).toBeLessThanOrEqual(155);
  });
});

describe('internal links to the recovery pages', () => {
  const files = fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.html'));
  const inbound = (slug) => {
    const re = new RegExp(`href="(?:https://www\\.fitmunch\\.com\\.au)?/${slug}(?:\\.html)?(?:[#?][^"]*)?"`);
    return files.filter((f) => f !== `${slug}.html` && re.test(read(f)));
  };
  for (const slug of ['pricing', 'meal-plan-software-personal-trainers', 'fitmunch-coach-vs-spreadsheets', 'weekly-meal-plan-australia']) {
    it(`/${slug} has at least 2 inbound links from other public pages`, () => {
      expect(inbound(slug).length).toBeGreaterThanOrEqual(2);
    });
  }
  it('index.html links to all four with crawlable hrefs', () => {
    const html = read('index.html');
    for (const slug of ['pricing', 'meal-plan-software-personal-trainers', 'fitmunch-coach-vs-spreadsheets', 'weekly-meal-plan-australia']) {
      expect(html).toContain(`href="/${slug}"`);
    }
  });
});

describe('edited files are ASCII and pass banned-copy checks', () => {
  const targets = [
    ...EDITED_PUBLIC.map((f) => [`public/${f}`, read(f)]),
    ...EDITED_ROOT.map((f) => [f, fs.readFileSync(path.join(__dirname, f), 'utf8')]),
  ];
  it('has 0 non-ASCII bytes', () => {
    const bad = [];
    for (const [name, text] of targets) {
      const n = Buffer.from(text, 'utf8').filter((b) => b > 127).length;
      if (n) bad.push(`${name}: ${n}`);
    }
    expect(bad).toEqual([]);
  });
  it('has no store names, banned cost words, entity names or price marks', () => {
    const banned = [
      /woolworths|woolies|\bcoles\b|\baldi\b/i,
      /\bsavings?\b|\bsaving\b/i,
      /\bcheap/i,
      /\bspecials?\b/i,
      /\bbudget/i,
      /pty\.? ?ltd/i,
      /inc\.?\s*gst/i,
      /\bgrok\b|\bgemini\b|\bxai\b/i,
    ];
    // Lines that existed before this pass and are not part of it: button busy states,
    // a code comment in pricing.html, and the receipt AI-provider disclosure on the home page.
    const PRE_EXISTING = [/>Saving\.\.\.'/, /\/\/ Yearly saving from/, /AI provider \(xAI or OpenAI\)/];
    const hits = [];
    for (const [name, text] of targets) {
      if (!name.startsWith('public/')) continue; // lib/answer-pages.js holds the guard patterns themselves
      const lines = text.split('\n').filter((l) => !PRE_EXISTING.some((p) => p.test(l)));
      const body = lines.join('\n');
      for (const re of banned) if (re.test(body)) hits.push(`${name}: ${re}`);
    }
    expect(hits).toEqual([]);
  });
});
