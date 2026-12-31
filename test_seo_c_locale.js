'use strict';

// SEO batch C: en-AU lang and locale signals.

const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');

const CHANGED = ['index.html', 'support.html', 'contact.html', 'refund.html', 'coach.html', 'macro-meal-planner.html'];
const PROTECTED_UNCHANGED = ['privacy.html', 'terms.html', 'for-pts.html'];

function jsonLd(html) {
  const out = [];
  const re = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) out.push(JSON.parse(m[1]));
  return out;
}

describe('SEO C: en-AU lang', () => {
  test.each(CHANGED)('%s has <html lang="en-AU">', (f) => {
    expect(read(f)).toMatch(/<html lang="en-AU">/);
  });

  test.each(PROTECTED_UNCHANGED)('%s is left alone (locked or protected, not switched to en-AU here)', (f) => {
    expect(read(f)).not.toMatch(/<html lang="en-AU">/);
  });
});

describe('SEO C: /macro-meal-planner locale signals', () => {
  const html = read('macro-meal-planner.html');

  test('og:locale is en_AU', () => {
    expect(html).toMatch(/<meta property="og:locale" content="en_AU"\s*\/?>/);
  });

  test('JSON-LD parses and every top-level object has inLanguage en-AU', () => {
    const blocks = jsonLd(html);
    expect(blocks.map((b) => b['@type'])).toEqual(['SoftwareApplication', 'FAQPage']);
    blocks.forEach((b) => expect(b.inLanguage).toBe('en-AU'));
  });

  test('existing JSON-LD content, title and canonical preserved', () => {
    const [app, faq] = jsonLd(html);
    expect(app.name).toBe('FitMunch');
    expect(app.offers.price).toBe('19.99');
    expect(faq.mainEntity).toHaveLength(10);
    expect(html).toMatch(/<link rel="canonical" href="https:\/\/www\.fitmunch\.com\.au\/macro-meal-planner"/);
    expect(html).toMatch(/<title>[^<]*Macro Meal Planner[^<]*<\/title>/);
  });
});
