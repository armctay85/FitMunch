'use strict';

const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, 'public', f), 'utf8');
const TITLE = 'FitMunch Pricing | Premium and Coach Plans';
const DESC = 'FitMunch pricing: Premium with a 14-day trial, free plan, and Coach plans for personal trainers.';
const OG_IMG = 'https://www.fitmunch.com.au/assets/og-image.jpg';

function meta(html, attr, name) {
  const re = new RegExp('<meta ' + attr + '="' + name + '" content="([^"]*)"');
  const m = html.match(re);
  return m ? m[1] : null;
}

function ldBlocks(html) {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi)].map((m) => JSON.parse(m[1]));
}

function visibleText(fragment) {
  return fragment.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

describe('pricing.html search signals', () => {
  const html = read('pricing.html');

  it('uses lang en-AU', () => {
    expect(html).toMatch(/<html lang="en-AU">/);
  });

  it('has Open Graph and Twitter tags from the existing title and description', () => {
    expect(html).toContain('<title>' + TITLE + '</title>');
    expect(meta(html, 'name', 'description')).toBe(DESC);
    expect(meta(html, 'property', 'og:type')).toBe('website');
    expect(meta(html, 'property', 'og:site_name')).toBe('FitMunch');
    expect(meta(html, 'property', 'og:title')).toBe(TITLE);
    expect(meta(html, 'property', 'og:description')).toBe(DESC);
    expect(meta(html, 'property', 'og:image')).toBe(OG_IMG);
    expect(meta(html, 'name', 'twitter:card')).toBeTruthy();
    expect(meta(html, 'name', 'twitter:title')).toBe(TITLE);
    expect(meta(html, 'name', 'twitter:description')).toBe(DESC);
    expect(meta(html, 'name', 'twitter:image')).toBe(OG_IMG);
  });

  it('has exactly one JSON-LD block with WebPage, BreadcrumbList and FAQPage', () => {
    const blocks = ldBlocks(html);
    expect(blocks).toHaveLength(1);
    const types = blocks[0]['@graph'].map((n) => n['@type']);
    expect(types).toEqual(['WebPage', 'BreadcrumbList', 'FAQPage']);
  });

  it('FAQPage copies only visible FAQ answers with no price figure or runtime span', () => {
    const faq = ldBlocks(html)[0]['@graph'].find((n) => n['@type'] === 'FAQPage');
    const section = html.match(/<section class="plain-block" id="faq"[\s\S]*?<\/section>/)[0];
    const pairs = [...section.matchAll(/<h3>([\s\S]*?)<\/h3>\s*<p>([\s\S]*?)<\/p>/g)].map((m) => ({
      q: m[1], raw: m[2], a: visibleText(m[2]),
    }));
    const eligible = pairs.filter((p) => !/data-fm-price|<span|A\$|\$/.test(p.raw));
    expect(eligible.length).toBeGreaterThan(0);
    expect(faq.mainEntity.map((e) => e.name)).toEqual(eligible.map((p) => p.q));
    expect(faq.mainEntity.map((e) => e.acceptedAnswer.text)).toEqual(eligible.map((p) => p.a));
  });

  it('adds no dollar figures to the head or JSON-LD', () => {
    const head = html.slice(0, html.indexOf('</head>'));
    const ld = head.match(/<script type="application\/ld\+json">[\s\S]*?<\/script>/)[0];
    expect(ld).not.toMatch(/\$/);
    expect(head.match(/<meta [^>]*(og|twitter)[^>]*>/g).join('')).not.toMatch(/\$/);
  });
});

describe('clean /for-pts links', () => {
  it('index.html links /for-pts twice with no .html form', () => {
    const html = read('index.html');
    expect(html.match(/href="\/for-pts"/g)).toHaveLength(2);
    expect(html).not.toContain('/for-pts.html');
  });

  it('pricing.html links /for-pts three times and keeps #coach', () => {
    const html = read('pricing.html');
    expect(html.match(/href="\/for-pts(#coach)?"/g)).toHaveLength(3);
    expect(html).toContain('href="/for-pts#coach"');
    expect(html).not.toContain('/for-pts.html');
  });
});

describe('Coach tier links on SEO landers', () => {
  const pages = [
    'meal-plan-software-personal-trainers.html',
    'pt-client-meal-plans.html',
    'fitmunch-coach-vs-spreadsheets.html',
  ];

  for (const f of pages) {
    it(f + ' has one tier link per tile and keeps the main trial button', () => {
      const html = read(f);
      const grid = html.match(/<div class="coach-prices">([\s\S]*?)<\/div><\/div><\/div><\/section>/)[1];
      const tiles = grid.split('</div><div>');
      expect(tiles).toHaveLength(2);
      expect(tiles[0]).toContain('A$39');
      expect(tiles[0]).toContain('<a class="coach-tier-link" href="/login.html?plan=coach-39#register">Start Coach Solo trial</a>');
      expect(tiles[0].match(/<a /g)).toHaveLength(1);
      expect(tiles[1]).toContain('A$79');
      expect(tiles[1]).toContain('<a class="coach-tier-link" href="/login.html?plan=coach-79#register">Start Coach Pro trial</a>');
      expect(tiles[1].match(/<a /g)).toHaveLength(1);
      expect(html).toContain('class="fm-btn fm-btn-leaf coach-trial" href="/for-pts#coach"');
      expect(html).not.toContain('data-fm-track');
      expect(html).not.toContain('fm-track.js');
    });

    it(f + ' styles the links in its own style block with dark brand colour and a tap target', () => {
      const html = read(f);
      const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
      expect(css).toMatch(/\.coach-prices a\.coach-tier-link\{[^}]*color:#0c6428/);
      expect(css).toMatch(/min-height:44px/);
    });
  }

  it('brand link colour has at least 4.5:1 contrast on the white tile', () => {
    const lin = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    const L = [0x0c, 0x64, 0x28].map(lin);
    const lum = 0.2126 * L[0] + 0.7152 * L[1] + 0.0722 * L[2];
    expect(1.05 / (lum + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('pricing.html mobile hero nav clearance (M-1)', () => {
  it('clears the nav: 84px at <=640px (one-row nav, 72px tall), 132px at <=380px (two-row nav)', () => {
    const html = read('pricing.html');
    const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
    expect(css).toMatch(/@media\(max-width:640px\)\{\s*\.pr-hero\{padding-top:84px;/);
    expect(css).toMatch(/@media\(max-width:380px\)\{\s*\.pr-hero\{padding-top:132px\}\s*\}/);
    expect(css).not.toContain('padding-top:152px');
  });
});
