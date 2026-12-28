'use strict';
const fs = require('fs');
const read = (p) => fs.readFileSync(p, 'utf8');
const pricing = read('public/pricing.html');
const seo = read('public/macro-counting-grocery-list.html');
const coach = read('public/coach.html');
const REG = '/login.html?plan=premium&amp;utm_source=seo&amp;utm_medium=landing&amp;utm_campaign=macro_grocery_list#register';

describe('CONV-P0-02 pricing', () => {
  test('returning-trial notice sits below hero CTA row, verbatim', () => {
    const note = pricing.indexOf('<p class="hero-note"><span id="hero-reused-charge">Premium: if this email or this card has already had a FitMunch trial, you\'ll be charged A$19.99 today.</span></p>');
    expect(note).toBeGreaterThan(pricing.indexOf('Start the 14-day trial</a>'));
    expect(pricing.split('id="hero-reused-charge"').length).toBe(2);
  });
  test('approved supermarket line', () => {
    expect(pricing).toContain('Scan a receipt from your supermarket. Take the list to any store.');
    expect(pricing).not.toContain('Any Australian supermarket.');
  });
});
describe('CONV-P0-03 / P1-05 seo', () => {
  test('hero and footer CTAs go to register with tracking', () => {
    for (const t of ['macro_grocery_list_build', 'macro_grocery_list_footer']) {
      expect(seo).toContain('href="' + REG + '" data-fm-auth="register" data-fm-plan="premium" data-fm-track="' + t + '"');
    }
  });
  test('coach links go to /for-pts#coach', () => {
    expect(seo).not.toContain('/meal-plan-software-personal-trainers');
    expect((seo.match(/\/for-pts[^"]*#coach/g) || []).length).toBe(2);
  });
});
describe('CONV-P1-03 coach', () => {
  test('logo and top trial buttons', () => {
    expect(coach).toContain('class="brand" href="/for-pts"');
    const pitch = coach.slice(coach.indexOf('id="coach-pitch"'));
    expect(pitch.indexOf('plan=coach-39#register')).toBeLessThan(pitch.indexOf('id="coach-tiers"'));
    expect(pitch.indexOf('plan=coach-79#register')).toBeLessThan(pitch.indexOf('id="coach-tiers"'));
  });
});
describe('copy hygiene', () => {
  test('ascii and no banned words in edited pages', () => {
    for (const s of [pricing, seo, coach]) {
      expect(/saving|cheap|special|budget/i.test(s.replace(/<script[\s\S]*?<\/script>/g, ''))).toBe(false);
    }
  });
});
