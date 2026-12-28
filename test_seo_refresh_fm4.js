'use strict';

const fs = require('fs');
const path = require('path');

const PAGES = [
  {
    file: 'macro-meal-planner.html',
    newQuestions: ['Can I get a meal plan from protein targets?'],
  },
  {
    file: 'meal-plan-for-one.html',
    newQuestions: [
      'Is this a meal kit for one person?',
      'Is a meal kit or a meal plan better for one person?',
    ],
  },
  {
    file: 'weekly-meal-plan-australia.html',
    newQuestions: [
      'Is this a weekly menu planner?',
      'How do I make a meal plan for a week?',
    ],
  },
  {
    file: 'meal-plan-and-workout-plan.html',
    newQuestions: [
      'Is this one plan or two?',
      'Can I build a custom meal and workout plan?',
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
    });
  }
});
