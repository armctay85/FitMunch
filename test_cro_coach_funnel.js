'use strict';

const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, 'public', f), 'utf8');
const FILES = [
  'coach.html',
  'pricing.html',
  'meal-plan-software-personal-trainers.html',
  'fitmunch-coach-vs-spreadsheets.html',
];
const COACH_UTM = '/coach?utm_source=seo&amp;utm_medium=organic&amp;utm_campaign=coach_funnel';

describe('Coach funnel CRO', () => {
  it('coach.html has distinct Coach 39 and Coach 79 trial CTAs with register links', () => {
    const html = read('coach.html');
    expect(html).toContain('href="/login.html?plan=coach-39#register">Start Coach Solo trial</a>');
    expect(html).toMatch(/<a [^>]*data-fm-plan="coach-39"[^>]*>Start Coach Solo trial<\/a>/);
    expect(html).toMatch(/<a [^>]*data-fm-plan="coach-79"[^>]*>Start Coach Pro trial<\/a>/);
    expect(html).not.toContain('Coach Starter');
    expect(html).toContain('href="/login.html?plan=coach-79#register">Start Coach Pro trial</a>');
    expect(html).not.toContain('>Start 14-day trial<');
    expect(html).toContain('href="#coach-tiers"');
    expect(html).toContain('id="coach-tiers"');
    expect(html).toContain('href="/app.html">Trainer dashboard</a>');
    expect(html).toContain('<h1>Coach plan builder</h1>');
    expect(html).toContain('Card required.');
  });

  it('pricing.html Coach card names the audience and links to /coach and /for-pts.html#coach', () => {
    const html = read('pricing.html');
    expect(html).toContain('For personal trainers and coaches managing clients.');
    expect(html).toContain('href="/coach"');
    expect(html).toContain('href="/for-pts.html#coach"');
  });

  it('SEO landers link to /coach with UTM and keep the /for-pts#coach CTA', () => {
    for (const f of ['meal-plan-software-personal-trainers.html', 'fitmunch-coach-vs-spreadsheets.html']) {
      const html = read(f);
      expect(html).toContain(`href="${COACH_UTM}"`);
      expect(html).toContain('href="/for-pts#coach"');
    }
  });

  it('the three /coach links are styled brand links, not default blue', () => {
    for (const f of ['meal-plan-software-personal-trainers.html', 'fitmunch-coach-vs-spreadsheets.html']) {
      expect(read(f)).toContain(`<a href="${COACH_UTM}" style="color:#7dffa3;font-weight:700">See how Coach works</a>`);
    }
    expect(read('pricing.html')).toContain('<a href="/coach" style="color:var(--leaf2);font-weight:700;text-decoration:underline">See how Coach works for trainers</a>');
  });

  it('edited files are ASCII-clean, with no banned words, store names or grocery prices', () => {
    for (const f of FILES) {
      const offenders = [];
      read(f).split('\n').forEach((line, i) => {
        const m = /[^\x00-\x7F]/.exec(line);
        if (m) offenders.push(`${f}:${i + 1}:${m.index + 1} U+${m[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
      });
      expect(offenders).toEqual([]);
    }
    for (const f of FILES) {
      const html = read(f);
      expect(html).not.toMatch(/\u2014|\u2013|\u201c|\u201d|\u2018|\u2019/);
      expect(html).not.toMatch(/Pty Ltd|inc\.? GST|Grok|Gemini|xAI/i);
      expect(html).not.toMatch(/\b(Woolworths|Woolies|Coles|Aldi|IGA)\b/);
      expect(html).not.toMatch(/\bcheap(er|est)?\b|\bbudget\b|\bspecials?\b/i);
    }
    for (const f of ['coach.html', 'meal-plan-software-personal-trainers.html', 'fitmunch-coach-vs-spreadsheets.html']) {
      expect(read(f)).not.toMatch(/\bsavings?\b|\bsaving\b/i);
      expect(read(f)).not.toMatch(/\$\d+\.\d{2}\b/);
    }
  });
});
