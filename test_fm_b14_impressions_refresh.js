/** FitMunch FM-B14: refresh of the 5 impression-bearing search pages and mobile hero nav clearance. */
const fs = require('fs');
const path = require('path');

const PAGES = [
  'family-meal-plan',
  'grocery-meal-planner',
  'high-protein-staples-meal-plan',
  'supermarket-meal-planner',
  'receipt-nutrition-scanner',
];
const read = (n) => fs.readFileSync(path.join(__dirname, 'public', `${n}.html`), 'utf8');
const BANNED = /\b(saving|savings|cheap|special|budget)\b/i;
const CHAINS = /\b(woolworths|woolies|coles|aldi|iga|costco|harris farm)\b/i;

function faqJsonLd(html) {
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map((m) => JSON.parse(m[1]));
  for (const b of blocks) {
    if (b['@type'] === 'FAQPage') return b.mainEntity;
    if (Array.isArray(b['@graph'])) {
      const f = b['@graph'].find((g) => g['@type'] === 'FAQPage');
      if (f) return f.mainEntity;
    }
  }
  return null;
}
function faqDom(html) {
  const dl = html.match(/<dl>(.*?)<\/dl>/s)[1];
  return [...dl.matchAll(/<dt>(.*?)<\/dt>\s*<dd>(.*?)<\/dd>/gs)].map((m) => [m[1], m[2]]);
}
const unesc = (t) => t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

describe.each(PAGES)('FM-B14 %s', (name) => {
  const html = read(name);

  test('mobile hero nav clearance at <=640px', () => {
    expect(html).toMatch(/@media\s*\(max-width:640px\)\s*\{[^}]*\.ln-hero[^{}]*\{padding-top:152px\}/);
  });

  test('has a single h1 and a unique title and description', () => {
    expect((html.match(/<h1[ >]/g) || []).length).toBe(1);
    expect(html).toMatch(/<title>[^<]{20,}<\/title>/);
    expect(html).toMatch(/<meta name="description" content="[^"]{60,}"/);
  });

  test('FAQ answers are synced with FAQPage JSON-LD', () => {
    const ld = faqJsonLd(html);
    const dom = faqDom(html);
    expect(ld).not.toBeNull();
    expect(dom.length).toBeGreaterThanOrEqual(4);
    expect(ld.length).toBe(dom.length);
    ld.forEach((q, i) => {
      expect(q.name).toBe(unesc(dom[i][0]));
      expect(q.acceptedAnswer.text).toBe(unesc(dom[i][1]));
    });
  });

  test('plain ASCII only', () => {
    expect(html.replace(/[\x00-\x7F]/g, '')).toBe('');
  });

  test('no banned words, supermarket chain names or em/en dashes', () => {
    expect(html).not.toMatch(BANNED);
    expect(html).not.toMatch(CHAINS);
    expect(html).not.toMatch(/[–—]|&mdash;|&ndash;|&#821[12];/);
  });

  test('no grocery prices or outcome claims', () => {
    const body = html.replace(/A\$19\.99/g, '');
    expect(body).not.toMatch(/\$\s?\d/);
    expect(html).not.toMatch(/\b(lose|burn) \d+\s?(kg|kilos|pounds)\b/i);
  });
});

describe('FM-B14 page specifics', () => {
  test('family page answers meat and fish and store choice', () => {
    const h = read('family-meal-plan');
    expect(h).toMatch(/meat and fish/);
    expect(faqDom(h).map((x) => x[0])).toEqual(expect.arrayContaining([
      'Does the plan assume a family of 4?',
      'Does FitMunch pick which store I shop at?',
    ]));
  });
  test('grocery page leads with grocery list and no longer bids for supermarket app', () => {
    const h = read('grocery-meal-planner');
    expect(h).toMatch(/<h1>Grocery meal planner: 7 days, one grocery list<\/h1>/);
    expect(h).not.toMatch(/Is there a supermarket meal planner app/);
  });
  test('receipt page hero is covered by the clearance rule', () => {
    expect(read('receipt-nutrition-scanner')).toMatch(/\.rn-hero\{padding-top:152px\}/);
  });
  test('protected files are untouched', () => {
    const { execSync } = require('child_process');
    const changed = execSync('git diff --name-only HEAD', { cwd: __dirname }).toString().split('\n');
    const staged = execSync('git diff --name-only --cached', { cwd: __dirname }).toString().split('\n');
    const prot = /^(eqa\/|test_eqa_|public\/(login|privacy|terms|for-pts|pricing)\.html$|public\/js\/fm-track\.js$|package\.json$|vercel\.json$)/;
    // Drew approved exactly these two edits on 30 Dec 2026 7:36am AEDT (login.html: invalid-invite
    // warning + 320px badge; test_eqa_round_h.js: brand page green #0F7A32 pin). Each is accepted
    // only while its content matches the approved sha256; any further edit is flagged again.
    const crypto = require('crypto');
    const approved = {
      'public/login.html': 'f71b24e7dae0225afdc8ca769e37b5b2af3e7ebd79035360ee533eecb3be0fde',
      'test_eqa_round_h.js': 'a0a3925e2b267d43ea52a27c63c761f75d940ee8cbd6f25c6f8fbb8ad2421e94',
    };
    const sha = (f) => crypto.createHash('sha256').update(require('fs').readFileSync(require('path').join(__dirname, f))).digest('hex');
    const flagged = [...changed, ...staged].filter((f) => prot.test(f))
      .filter((f) => !(approved[f] && sha(f) === approved[f]));
    expect(flagged).toEqual([]);
  });
});
