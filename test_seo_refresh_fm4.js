'use strict';

const fs = require('fs');
const path = require('path');

const PAGES = [
  {
    file: 'macro-meal-planner.html',
    headings: ['A delivered macro week vs your own shop', 'A meal plan from your protein targets'],
    newQuestions: ['Can I get a meal plan from protein targets?'],
  },
  {
    file: 'meal-plan-for-one.html',
    headings: [
      'Repeat a few meals, shop once',
      'Meal kit for one person or a meal plan for one?',
      'The grocery list for one, and your haul score',
    ],
    newQuestions: [
      'Is this a meal kit for one person?',
      'Is a meal kit or a meal plan better for one person?',
    ],
  },
  {
    file: 'weekly-meal-plan-australia.html',
    headings: ['How a macro-matched grocery list works in FitMunch'],
    newQuestions: [
      'Is this a weekly menu planner?',
      'How do I make a meal plan for a week?',
    ],
  },
  {
    file: 'meal-plan-and-workout-plan.html',
    headings: ['How it works'],
    newQuestions: [
      'Is this one plan or two?',
      'Can FitMunch create a personalised meal and workout plan for me?',
    ],
  },
];

function read(file) {
  return fs.readFileSync(path.join(__dirname, 'public', file), 'utf8');
}

function faqQuestions(html) {
  const re = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const data = JSON.parse(m[1]);
    if (data && data['@type'] === 'FAQPage') {
      return data.mainEntity.map((e) => e.name);
    }
  }
  return null;
}

function decode(str) {
  return str
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function metaContent(html, attr, name) {
  const re = new RegExp('<meta\\s+' + attr + '="' + name + '"\\s+content="([^"]*)"');
  const m = re.exec(html);
  return m ? decode(m[1]) : null;
}

function jsonLdDescriptions(html) {
  const re = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  const out = [];
  let m;
  while ((m = re.exec(html)) !== null) {
    const data = JSON.parse(m[1]);
    if (data && typeof data.description === 'string') out.push(data.description);
  }
  return out;
}

function visibleText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
}

describe('FM-T4 search refresh: FAQ schema matches visible text', () => {
  for (const page of PAGES) {
    describe(page.file, () => {
      const html = read(page.file);
      const questions = faqQuestions(html);
      const text = visibleText(html);

      it('has a FAQPage JSON-LD block with questions', () => {
        expect(questions).not.toBeNull();
        expect(questions.length).toBeGreaterThan(0);
      });

      it('shows every FAQPage question in the visible page text', () => {
        for (const q of questions) {
          expect(text).toContain(q);
        }
      });

      it('includes the new FAQ questions in the schema and on the page', () => {
        for (const q of page.newQuestions) {
          expect(questions).toContain(q);
          expect(text).toContain(q);
        }
      });

      it('uses one identical description in meta, og, twitter and JSON-LD', () => {
        const desc = metaContent(html, 'name', 'description');
        expect(desc).toBeTruthy();
        const og = metaContent(html, 'property', 'og:description');
        const tw = metaContent(html, 'name', 'twitter:description');
        if (og !== null) expect(og).toBe(desc);
        if (tw !== null) expect(tw).toBe(desc);
        for (const d of jsonLdDescriptions(html)) {
          expect(d).toBe(desc);
        }
      });

      it('shows the new section headings', () => {
        const h2s = [];
        const re = /<h2[^>]*>([\s\S]*?)<\/h2>/g;
        let m;
        while ((m = re.exec(html)) !== null) h2s.push(decode(m[1]).trim());
        for (const h of page.headings) {
          expect(h2s).toContain(h);
        }
      });
    });
  }
});

describe('FM-T4 mobile hero clears the two-row nav', () => {
  for (const file of ['meal-plan-for-one.html', 'macro-meal-planner.html']) {
    it(file + ' sets hero padding-top of at least 152px at max-width 640px', () => {
      const html = read(file);
      const m = /@media\s*\(\s*max-width:\s*640px\s*\)\s*\{([^}]*)\}/.exec(html);
      expect(m).not.toBeNull();
      const p = /\.ln-hero\s*\{\s*padding-top:\s*(\d+)px/.exec(m[1]);
      expect(p).not.toBeNull();
      expect(Number(p[1])).toBeGreaterThanOrEqual(152);
    });
  }
});
