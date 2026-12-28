'use strict';

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const app = require('./server.js');

const PUB = path.join(__dirname, 'public');
const SLUG = 'macro-counting-grocery-list';
const URL_FULL = `https://www.fitmunch.com.au/${SLUG}`;
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');

function jsonLd(html) {
  const out = [];
  const re = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) out.push(JSON.parse(m[1]));
  return out;
}

function nodes(html) {
  return jsonLd(html).flatMap((b) => (b['@graph'] ? b['@graph'] : [b]));
}

describe('macro counting grocery list page', () => {
  const file = `${SLUG}.html`;
  let html;
  beforeAll(() => {
    html = read(file);
  });

  it('exists and is pure ASCII', () => {
    expect(fs.existsSync(path.join(PUB, file))).toBe(true);
    expect(/[^\x00-\x7F]/.test(html)).toBe(false);
  });

  it('has a self-canonical on the www host', () => {
    const m = html.match(/<link rel="canonical" href="([^"]+)"/);
    expect(m && m[1]).toBe(URL_FULL);
  });

  it('has valid WebPage, BreadcrumbList and FAQPage JSON-LD', () => {
    const types = nodes(html).map((n) => n['@type']);
    expect(types).toEqual(expect.arrayContaining(['WebPage', 'BreadcrumbList', 'FAQPage']));
    const web = nodes(html).find((n) => n['@type'] === 'WebPage');
    expect(web.url).toBe(URL_FULL);
  });

  it('FAQPage JSON-LD matches the visible FAQ text', () => {
    const faq = nodes(html).find((n) => n['@type'] === 'FAQPage');
    const dl = html.match(/<dl>([\s\S]*?)<\/dl>/)[1];
    const dts = [...dl.matchAll(/<dt>([\s\S]*?)<\/dt>/g)].map((m) => m[1]);
    const dds = [...dl.matchAll(/<dd>([\s\S]*?)<\/dd>/g)].map((m) => m[1]);
    expect(faq.mainEntity.length).toBe(dts.length);
    expect(dts.length).toBeGreaterThan(0);
    faq.mainEntity.forEach((q, i) => {
      expect(q.name).toBe(dts[i]);
      expect(q.acceptedAnswer.text).toBe(dds[i]);
    });
  });

  it('has no banned words', () => {
    const banned = [
      /\bsavings?\b/i, /\bsaving\b/i, /\bcheap/i, /\bspecial/i, /\bbudget/i,
      /woolworths/i, /\bcoles\b/i, /\baldi\b/i,
      /pty\s*ltd/i, /inc\.?\s*gst/i,
      /\bgrok\b/i, /\bgemini\b/i, /\bxai\b/i,
    ];
    for (const re of banned) expect(html).not.toMatch(re);
  });

  it('table values match the FitMunch food database', () => {
    const { FOODS } = require('./food-db.js');
    expect(Array.isArray(FOODS) && FOODS.length > 0).toBe(true);
    const list = FOODS;
    const byName = (n) => list.find((f) => f.name === n);
    const rows = {
      'Chicken breast': 'Chicken breast (raw)',
      'Lean beef mince': 'Beef mince (lean raw)',
      'Tinned tuna in springwater': 'Tuna in springwater',
      'Eggs': 'Eggs raw',
      'Greek yoghurt, low fat': 'Greek yoghurt (plain, low fat)',
      'Cottage cheese': 'Cottage cheese',
      'Rolled oats (dry)': 'Rolled oats (dry)',
      'Brown rice (cooked)': 'Brown rice (cooked)',
      'Sweet potato (raw)': 'Sweet potato raw',
      'Lentils (cooked)': 'Lentils (cooked)',
      'Olive oil': 'Olive oil',
      'Almonds': 'Almonds',
      'Avocado': 'Avocado',
      'Broccoli (raw)': 'Broccoli raw',
      'Spinach': 'Spinach',
    };
    for (const [label, dbName] of Object.entries(rows)) {
      const tr = html.match(new RegExp(`<tr><td data-label="Item">${label.replace(/[()]/g, '\\$&')}</td>[\\s\\S]*?</tr>`));
      expect(tr).toBeTruthy();
      const nums = [...tr[0].matchAll(/data-label="(Protein|Carbs|Fat) g">([\d.]+)</g)].map((m) => Number(m[2]));
      const f = byName(dbName);
      expect(f).toBeTruthy();
      expect(nums).toEqual([f.p, f.c, f.f]);
    }
  });
});

describe('narrow screen layout and list copy', () => {
  const html = read(`${SLUG}.html`);
  const mobile = (html.match(/@media\(max-width:640px\)\{([\s\S]*?)\n\}\n<\/style>/) || [])[1] || '';

  it('gives the hero enough top padding to clear the two-row mobile nav (over 120px)', () => {
    const m = mobile.match(/\.ln-hero\{padding-top:(\d+)px\}/);
    expect(m).not.toBeNull();
    expect(Number(m[1])).toBeGreaterThan(120);
  });

  it('stacks table rows with data-label so Carbs and Fat are visible without sideways scroll', () => {
    expect(mobile).toMatch(/\.mg-table\{min-width:0\}/);
    expect(mobile).toMatch(/\.mg-table td::before\{content:attr\(data-label\)/);
    expect(mobile).toMatch(/\.mg-table[^{]*td\{display:block/);
    expect(html).toContain('<td data-label="Carbs g">26</td>');
    expect(html).toContain('<td data-label="Fat g">1</td>');
  });

  it('states the per 100 g basis in a visible line before the table', () => {
    const line = html.indexOf('<p class="ln-note mg-basis">Macros in this table are grams per 100 g.</p>');
    const table = html.indexOf('<table class="mg-table"');
    expect(line).toBeGreaterThan(-1);
    expect(table).toBeGreaterThan(-1);
    expect(line).toBeLessThan(table);
  });

  it('lists brown rice with one weight, not mixed cooked and dry weights', () => {
    expect(html).toContain('Brown rice <em>1 kg</em>');
    expect(html).not.toMatch(/cooked weight in table|1 kg dry/);
  });
});

describe('sitemap and routing', () => {
  it('sitemap lists the page', () => {
    expect(read('sitemap.xml')).toContain(`<loc>${URL_FULL}</loc>`);
  });

  it('server.js declares the clean-URL route', () => {
    const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
    expect(src).toMatch(new RegExp(`app\\.get\\('/${SLUG}'.*${SLUG}\\.html`));
  });

  it('GET /macro-counting-grocery-list serves the page with the canonical', async () => {
    const res = await request(app).get(`/${SLUG}`).expect(200);
    expect(res.text).toContain(`<link rel="canonical" href="${URL_FULL}"/>`);
  });
});

describe('internal links and locked strings', () => {
  for (const f of ['macro-meal-planner.html', 'receipt-nutrition-scanner.html', 'weekly-meal-plan-australia.html']) {
    it(`${f} links to the page`, () => {
      expect(read(f)).toMatch(new RegExp(`href="/${SLUG}"`));
    });
  }

  it('locked strings are still present where they live', () => {
    expect(read('weekly-meal-plan-australia.html')).toContain('Receipts feed your pantry');
    const all = fs.readdirSync(PUB).filter((f) => f.endsWith('.html'))
      .some((f) => read(f).includes('AI coaching insights'));
    expect(all).toBe(true);
  });

  it('the new page does not contain the locked strings', () => {
    const html = read(`${SLUG}.html`);
    expect(html).not.toContain('AI coaching insights');
    expect(html).not.toContain('Receipts feed your pantry');
  });
});
