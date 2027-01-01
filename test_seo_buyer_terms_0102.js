'use strict';

/**
 * FitMunch SEO buyer-term pages (2 Jan 2027).
 * Sharpen 4 existing pages for the buyer terms closest to page 1:
 *   /ai-meal-plan-shopping-list  "meal planner with shopping list"
 *   /family-meal-plan            "family meal planning"
 *   /receipt-nutrition-scanner   "food scanner australia"
 *   /ai-meal-planner-australia   "meal planner australia"
 * Drew 2 Jan 2027 9:01am AEDT: "Yes, copy and links for these 4 pages only".
 * lib/answer-pages.js must stay byte-identical to main.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');

const TARGETS = [
  { file: 'ai-meal-plan-shopping-list.html', route: '/ai-meal-plan-shopping-list', term: /meal planner with shopping list/i },
  { file: 'family-meal-plan.html', route: '/family-meal-plan', term: /family meal planning/i },
  { file: 'receipt-nutrition-scanner.html', route: '/receipt-nutrition-scanner', term: /food scanner australia/i },
  { file: 'ai-meal-planner-australia.html', route: '/ai-meal-planner-australia', term: /meal planner australia/i },
];

const decode = (s) => String(s)
  .replace(/&middot;/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/&nbsp;/g, ' ')
  .replace(/&#39;|&apos;/g, "'")
  .replace(/&quot;/g, '"')
  .replace(/<[^>]+>/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const titleOf = (html) => decode((html.match(/<title>([^<]*)<\/title>/i) || [])[1] || '');
const h1Of = (html) => decode((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || '');

function bodyText(html) {
  let b = html.slice(Math.max(0, html.search(/<body/i)));
  b = b.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  return decode(b);
}

function mainBlob(rel) {
  return execFileSync('git', ['show', `origin/main:${rel}`], { cwd: ROOT }).toString('utf8');
}

describe('SEO buyer terms: titles and H1s unique across the site', () => {
  const pages = fs.readdirSync(PUB).filter((f) => f.endsWith('.html'));
  test('every public page title is unique', () => {
    const seen = new Map();
    const dups = [];
    for (const f of pages) {
      const t = titleOf(read(f)).toLowerCase();
      if (!t) continue;
      if (seen.has(t)) dups.push([t, seen.get(t), f]);
      seen.set(t, f);
    }
    expect(dups).toEqual([]);
  });
  test('every public page H1 is unique', () => {
    const seen = new Map();
    const dups = [];
    for (const f of pages) {
      const t = h1Of(read(f)).toLowerCase();
      if (!t) continue;
      if (seen.has(t)) dups.push([t, seen.get(t), f]);
      seen.set(t, f);
    }
    expect(dups).toEqual([]);
  });
});

describe('SEO buyer terms: target term in title, H1 and first 100 words', () => {
  for (const t of TARGETS) {
    test(`${t.route} carries its buyer term`, () => {
      const html = read(t.file);
      expect(titleOf(html)).toMatch(t.term);
      expect(h1Of(html)).toMatch(t.term);
      expect(titleOf(html).length).toBeLessThanOrEqual(60);
      expect((html.match(/<h1[\s>]/g) || []).length).toBe(1);
      const first100 = bodyText(html).split(' ').slice(0, 100).join(' ');
      expect(first100).toMatch(t.term);
    });
  }
});

describe('SEO buyer terms: real product screenshots with descriptive alt text', () => {
  for (const t of TARGETS) {
    test(`${t.route} shows a real product screenshot`, () => {
      const html = read(t.file);
      const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0])
        .filter((tag) => !/logo/i.test(tag));
      expect(imgs.length).toBeGreaterThanOrEqual(1);
      for (const tag of imgs) {
        const src = (tag.match(/src="([^"]+)"/) || [])[1] || '';
        const alt = (tag.match(/alt="([^"]*)"/) || [])[1] || '';
        expect(src.startsWith('/')).toBe(true);
        expect(fs.existsSync(path.join(PUB, src))).toBe(true);
        expect(alt.trim().length).toBeGreaterThanOrEqual(15);
        expect(alt).not.toMatch(/\b(woolworths|woolies|coles|aldi|iga|costco)\b/i);
      }
    });
  }
});

describe('SEO buyer terms: 4 to 7 FAQs, matched by FAQPage JSON-LD', () => {
  for (const t of TARGETS) {
    test(`${t.route} FAQ count and JSON-LD agree`, () => {
      const html = read(t.file);
      const dl = html.match(/<dl>([\s\S]*?)<\/dl>/);
      expect(dl).not.toBeNull();
      const qs = [...dl[1].matchAll(/<dt>([\s\S]*?)<\/dt>/g)].map((m) => decode(m[1]));
      expect(qs.length).toBeGreaterThanOrEqual(4);
      expect(qs.length).toBeLessThanOrEqual(7); // family page already has 7 genuine FAQs; keep them
      const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
      let faq = null;
      for (const b of blocks) {
        if (b['@type'] === 'FAQPage') faq = b.mainEntity;
        if (Array.isArray(b['@graph'])) {
          const f = b['@graph'].find((g) => g['@type'] === 'FAQPage');
          if (f) faq = f.mainEntity;
        }
      }
      expect(faq).not.toBeNull();
      expect(faq.map((q) => decode(q.name))).toEqual(qs);
    });
  }
});

describe('SEO buyer terms: internal links', () => {
  test('home page links each of the 4 pages before the footer, with descriptive anchors', () => {
    const home = read('index.html');
    const body = home.slice(0, home.search(/<footer/i));
    for (const t of TARGETS) {
      const re = new RegExp(`<a\\b[^>]*href="${t.route}"[^>]*>([\\s\\S]*?)<\\/a>`, 'g');
      const anchors = [...body.matchAll(re)].map((m) => decode(m[1]));
      expect(anchors.length).toBeGreaterThanOrEqual(1);
      for (const a of anchors) expect(a.split(' ').length).toBeGreaterThanOrEqual(2);
    }
  });
  test('/ai-meal-planner-australia links the other 3 pages with descriptive anchors', () => {
    const html = read('ai-meal-planner-australia.html');
    const body = html.slice(0, html.search(/<footer/i));
    for (const t of TARGETS.filter((x) => x.route !== '/ai-meal-planner-australia')) {
      const re = new RegExp(`<a\\b[^>]*href="${t.route}"[^>]*>([\\s\\S]*?)<\\/a>`, 'g');
      const anchors = [...body.matchAll(re)].map((m) => decode(m[1]));
      expect(anchors.length).toBeGreaterThanOrEqual(1);
      for (const a of anchors) expect(a.split(' ').length).toBeGreaterThanOrEqual(2);
    }
  });
  test('sitemap lists the 4 URLs with lastmod 2027-01-02', () => {
    const xml = read('sitemap.xml');
    for (const t of TARGETS) {
      const re = new RegExp(`<loc>https://www\\.fitmunch\\.com\\.au${t.route}</loc>\\s*<lastmod>2027-01-02</lastmod>`);
      expect(xml).toMatch(re);
    }
  });
});

describe('SEO buyer terms: copy rules on the 4 pages', () => {
  const BANNED = /\b(saving|savings|cheap|special|budget)\b/i;
  const STORES = /\b(woolworths|woolies|coles|aldi|iga|costco|harris farm)\b/i;
  const MODELS = /\b(grok|google|gemini|xai|openai)\b/i;
  for (const t of TARGETS) {
    test(`${t.route} has no banned words, store names, model names or Pty Ltd`, () => {
      const html = read(t.file);
      const text = bodyText(html) + ' ' + titleOf(html) + ' ' + decode((html.match(/name="description" content="([^"]*)"/) || [])[1] || '');
      expect(text).not.toMatch(BANNED);
      expect(text).not.toMatch(STORES);
      expect(text).not.toMatch(MODELS);
      expect(html).not.toMatch(/pty ltd|inc\. gst/i);
    });
    test(`${t.route} differs from main only by ASCII lines`, () => {
      const before = mainBlob(`public/${t.file}`).split('\n');
      const after = read(t.file).split('\n');
      const beforeSet = new Set(before);
      const added = after.filter((l) => !beforeSet.has(l));
      const nonAscii = added.filter((l) => /[^\x00-\x7F]/.test(l));
      expect(nonAscii).toEqual([]);
    });
  }
});

describe('SEO buyer terms: protected lib/answer-pages.js untouched', () => {
  test('lib/answer-pages.js is byte-identical to origin/main', () => {
    const a = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'lib', 'answer-pages.js'))).digest('hex');
    const b = crypto.createHash('sha256').update(execFileSync('git', ['show', 'origin/main:lib/answer-pages.js'], { cwd: ROOT })).digest('hex');
    expect(a).toBe(b);
  });
  test('every page entry and the template/render functions hash the same as origin/main', () => {
    const split = (src) => {
      const start = src.indexOf('const PAGES = [');
      const end = src.indexOf('const RETIRED_SLUGS');
      const data = src.slice(start, end);
      const entries = data.split(/\n  \{\n    slug: /).slice(1).map((e) => 'slug: ' + e);
      const rest = src.slice(0, start) + src.slice(end);
      return { entries, rest };
    };
    const now = split(fs.readFileSync(path.join(ROOT, 'lib', 'answer-pages.js'), 'utf8'));
    const base = split(mainBlob('lib/answer-pages.js'));
    const h = (s) => crypto.createHash('sha256').update(s).digest('hex');
    expect(now.entries.length).toBe(base.entries.length);
    expect(now.entries.map(h)).toEqual(base.entries.map(h));
    // Template, layout, renderPage, buildPage, audit and guards.
    expect(h(now.rest)).toBe(h(base.rest));
    for (const fn of ['function renderPage(', 'function buildPage(', 'function auditIssues(', 'function esc(']) {
      expect(now.rest).toContain(fn);
    }
  });
  test('generated answer pages and generator are unchanged from origin/main', () => {
    const { PAGES } = require('./lib/answer-pages');
    for (const p of PAGES) {
      const rel = `public/${p.slug}.html`;
      expect(fs.readFileSync(path.join(ROOT, rel), 'utf8')).toBe(mainBlob(rel));
    }
    expect(fs.readFileSync(path.join(ROOT, 'scripts', 'generate-answer-pages.js'), 'utf8')).toBe(mainBlob('scripts/generate-answer-pages.js'));
  });
});

describe('SEO buyer terms R2', () => {
  const introOf = (html) => {
    const after = html.slice(html.indexOf('</h1>') + 5);
    const m = after.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
    return m ? decode(m[1]) : '';
  };
  for (const t of TARGETS) {
    test(`R2 M4 ${t.route} has the exact term in title, H1 and first 100 words of its intro`, () => {
      const html = read(t.file);
      expect(titleOf(html)).toMatch(t.term);
      expect(h1Of(html)).toMatch(t.term);
      expect(introOf(html).split(' ').slice(0, 100).join(' ')).toMatch(t.term);
    });
    test(`R2 M2 ${t.route} JSON-LD FAQ answers are identical to visible answers`, () => {
      const html = read(t.file);
      const visible = [...html.matchAll(/<dt>([\s\S]*?)<\/dt>\s*<dd>([\s\S]*?)<\/dd>/g)].map((m) => [decode(m[1]), decode(m[2])]);
      const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
      const faqs = blocks.flatMap((b) => (Array.isArray(b['@graph']) ? b['@graph'] : [b])).filter((b) => b['@type'] === 'FAQPage');
      expect(faqs.length).toBe(1);
      expect(visible.length).toBeGreaterThanOrEqual(4);
      expect(faqs[0].mainEntity.map((q) => [q.name, q.acceptedAnswer.text])).toEqual(visible);
    });
    test(`R2 M1 ${t.route} centres a consumer image within the image weight budget`, () => {
      const html = read(t.file);
      const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]).filter((tag) => !/logo/i.test(tag));
      expect(imgs.length).toBeGreaterThanOrEqual(1);
      expect(html).not.toContain('coach-plan-client-a');
      const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
      const consumer = ['/assets/fm-shopping-list-390.png', '/assets/fm-app-week.webp', '/assets/fm-app-week-mobile.webp'];
      for (const tag of imgs) {
        const src = (tag.match(/src="([^"]+)"/) || [])[1];
        const style = (tag.match(/style="([^"]*)"/) || [])[1] || '';
        if (['/family-meal-plan', '/ai-meal-plan-shopping-list'].includes(t.route)) expect(consumer).toContain(src);
        expect(vercel.headers.map((r) => r.source)).toContain(src);
        expect(fs.statSync(path.join(PUB, src)).size).toBeLessThanOrEqual(120 * 1024); // same budget as test_home_hero_shoulds.js
        expect(style).toMatch(/margin(?:-left|-right|-inline)?:[^;"]*auto/);
      }
    });
  }
  test('R2 M3 baseline checks use a committed fixture instead of git refs', () => {
    const self = fs.readFileSync(__filename, 'utf8');
    expect(self.includes('child_' + 'process')).toBe(false);
    expect(self.includes('origin/' + 'main:')).toBe(false);
    const fixture = require('./scripts/fixtures/seo-buyer-terms-main.json');
    expect(fixture.base).toBe('0247fbe27581029ef295f8e4ddc1a6be0f622ab1');
    expect(crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'lib', 'answer-pages.js'))).digest('hex')).toBe(fixture.answerPages);
    expect(self.includes('seo-buyer-terms-main.json')).toBe(true);
  });
});
