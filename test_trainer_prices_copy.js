const fs = require('fs');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, 'public', f), 'utf8');

describe('trainer prices match pricing.html (A$39 / A$79)', () => {
  const app = read('app.html');
  test('pricing.html fills Coach prices from the live config, which is A$39 and A$79', () => {
    const pricing = read('pricing.html');
    expect(pricing).toContain('data-fm-price="coach39Amount"');
    expect(pricing).toContain('data-fm-price="coach79Amount"');
    expect(pricing).toContain('data-fm-price="coach39Monthly"');
    expect(pricing).toContain('data-fm-price="coach79Monthly"');
    const prices = require('./lib/public-prices');
    expect(prices.COACH_39_AMOUNT_LABEL).toBe('A$39');
    expect(prices.COACH_79_AMOUNT_LABEL).toBe('A$79');
    expect(prices.COACH_39_MONTHLY_LABEL).toBe('A$39 a month');
    expect(prices.COACH_79_MONTHLY_LABEL).toBe('A$79 a month');
  });
  test('Coach card, cells and FAQ keep the trial line and do not carry the Premium reused-card charge', () => {
    const pricing = read('pricing.html');
    const coachStart = pricing.indexOf('<div class="p-name">Coach</div>');
    const coachCard = pricing.slice(coachStart, pricing.indexOf('See Coach plans', coachStart));
    expect(coachCard).toContain('14-day trial, card required. Cancel before the trial ends and you are not charged.');
    expect(coachCard).not.toContain("you'll be charged A$19.99 today");
    const coachTrialCells = [...pricing.matchAll(/<td data-label="Coach[^"]*">([^<]*)<\/td>/g)]
      .map((m) => m[1])
      .filter((text) => /charged/.test(text));
    expect(coachTrialCells).toEqual([
      'Yes. Cancel before the trial ends and you are not charged.',
      'Yes. Cancel before the trial ends and you are not charged.',
    ]);
    const faqStart = pricing.indexOf('What do the two Coach plans include?');
    const faq = pricing.slice(faqStart, pricing.indexOf('</section>', faqStart));
    expect(faq).toContain('Cancel before the trial ends and you are not charged.');
    expect(faq).not.toContain("you'll be charged A$19.99 today");
    expect(pricing).toContain('id="premium-trial-note">14-day free trial, then A$19.99 a month. Cancel anytime. Premium: if this email or this card has already had a FitMunch trial, you\'ll be charged A$19.99 today.');
    expect(pricing).toContain('<td data-label="Premium" id="premium-trial-compare">Yes. Cancel before the trial ends and you are not charged. Premium: if this email or this card has already had a FitMunch trial, you\'ll be charged A$19.99 today.</td>');
  });
  test('the Premium comparison cell keeps the monthly charge in HTML, and the yearly toggle rewrites that cell', () => {
    const pricing = read('pricing.html');
    const monthly = "Yes. Cancel before the trial ends and you are not charged. Premium: if this email or this card has already had a FitMunch trial, you'll be charged A$19.99 today.";
    const yearly = "Yes. Cancel before the trial ends and you are not charged. Premium: if this email or this card has already had a FitMunch trial, you'll be charged A$149.99 today.";
    expect(pricing).toContain(`<td data-label="Premium" id="premium-trial-compare">${monthly}</td>`);
    const handler = pricing.slice(pricing.indexOf('function setBilling(mode)'), pricing.indexOf("fetch('/api/pricing/config'"));
    expect(handler).toContain("getElementById('premium-trial-compare')");
    expect(handler).toContain(yearly);
    expect(handler).toContain(monthly);
    const monthlyCharge = "Premium: if this email or this card has already had a FitMunch trial, you'll be charged A$19.99 today.";
    expect(pricing).toContain(`<span id="faq-reused-charge">${monthlyCharge}</span>`);
    expect(pricing).toContain(`<span id="terms-reused-charge">${monthlyCharge}</span>`);
    expect(handler).toContain("'faq-reused-charge', 'terms-reused-charge'");
    expect(pricing).toContain(`<span id="hero-reused-charge">${monthlyCharge}</span>`);
    expect(handler).toContain("['hero-reused-charge', 'faq-reused-charge', 'terms-reused-charge']");
    expect(handler).toContain('el.textContent = reusedCharge');
    expect(pricing).toContain('<span id="premium-hero-price" data-fm-price="premiumMonthly">A$19.99 a month</span>');
    expect(pricing).toContain('<span id="premium-compare-price" data-fm-price="premiumMonthly">A$19.99 a month</span>');
    expect(handler).toContain("'premium-hero-price', 'premium-compare-price'");
    expect(handler).toContain("charge + (annual ? ' a year' : ' a month')");
  });
  test('in-app Billing shows A$39 and A$79 and sells the coach plans', () => {
    expect(app).toContain('>A$39<');
    expect(app).toContain('>A$79<');
    expect(app).toContain("startCheckout('coach-39', this)");
    expect(app).toContain("startCheckout('coach-79', this)");
    expect(app).toMatch(/plan === 'coach-39' \|\| plan === 'coach-79'\) \? '\/coach\/checkout'/);
  });
  test.each(['app.html', 'success.html', 'pricing.html', 'for-pts.html'])('%s shows no old trainer prices', (f) => {
    expect(read(f)).not.toMatch(/\$59(\.99)?\b|\$99\b(?!\.)|PT Starter|PT Pro/i);
  });
});

describe('copy hygiene', () => {
  test('meal plan timing is not understated', () => {
    const app = read('app.html');
    expect(app).not.toMatch(/~\s*15 seconds|about 30 seconds/);
    expect(app).toContain('Takes up to 45 seconds · common Australian supermarket ingredients');
    expect(app).toContain('No plan yet. Generate an Aussie supermarket week in up to 45 seconds.');
  });
  test('no dead fmNotifications hook in script.js', () => {
    expect(read('script.js')).not.toContain('fmNotifications');
  });
});

describe('trainer Billing', () => {
  const app = read('app.html');
  const billing = app.slice(app.indexOf('id="view-billing"'), app.indexOf('<!-- ══ HOME'));
  test('no store names in the planner lines', () => {
    const lines = app.split('\n').filter((l) => /Takes up to 45 seconds|in up to 45 seconds\./.test(l));
    // Generator timing line, plus the empty-state sentence shipped hidden (one copy, not a second painted sentence).
    expect(lines).toHaveLength(2);
    for (const l of lines) expect(l).not.toMatch(/Woolies|Coles|Woolworths/i);
    const meal = app.slice(app.indexOf('id="home-mealplan"'), app.indexOf('My Workout Plan'));
    expect(meal).toContain('No plan yet. Generate an Aussie supermarket week in up to 45 seconds.');
    expect(meal).toMatch(/id="home-plan-empty"[^>]*\bhidden\b/);
    expect(app).toMatch(/\.home-plan-empty\[hidden\]\{display:none!important\}/);
    const paint = app.slice(app.indexOf('function paintHomeMealCard('), app.indexOf('async function readMealPlans('));
    expect(paint).not.toContain('No plan yet. Generate an Aussie supermarket week in up to 45 seconds.');
    expect(paint).toContain('empty.hidden = true');
    expect(paint.indexOf('empty.hidden = false')).toBeGreaterThan(paint.indexOf("kind === 'error'"));
    expect(paint.indexOf('empty.hidden = false')).toBeGreaterThan(paint.indexOf("kind === 'loading'"));
  });
  test('no checkout for retired pt-* plans', () => {
    expect(app).not.toMatch(/startCheckout\(\s*['"]pt-/);
  });
  test('Coach buttons are full size (44px), not btn-sm', () => {
    const btns = billing.match(/<button[^>]*data-coach-plan[^>]*>/g) || [];
    expect(btns).toHaveLength(2);
    for (const b of btns) {
      expect(b).not.toMatch(/btn-sm/);
      expect(b).toMatch(/min-height:44px/);
    }
  });
  test('Coach section is hidden by default, first in Billing, and shown only for role pt', () => {
    expect(billing).toMatch(/<div id="billing-coach" hidden/);
    expect(billing.indexOf('id="billing-coach"')).toBeLessThan(billing.indexOf("startCheckout('premium'"));
    expect(app).toMatch(/const isPt = !!\(S\.user && S\.user\.role === 'pt'\);\s*box\.hidden = !isPt;/);
  });
  test('trainer Billing marks the current plan, shows the client cap and links the portal', () => {
    expect(app).toContain("API('/coach/billing-status')");
    expect(app).toContain("API('/billing-portal', { method: 'POST'");
    expect(billing).toContain('Manage billing');
    expect(app).toContain('Current plan');
  });
});

describe('#92 r2 lows and shoulds', () => {
  const app = read('app.html');
  test('old-price regex is case-insensitive (lowercase fixtures are caught)', () => {
    const re = /\$59(\.99)?\b|\$99\b(?!\.)|PT Starter|PT Pro/i;
    expect('pt pro plan').toMatch(re);
    expect('pt starter').toMatch(re);
  });
  test('trainer Billing sets its own subtitle', () => {
    expect(app).toContain("'Coach plans for trainers. 14-day trial. Manage or cancel any time.'");
  });
  test('Coach and Premium prices share the billing-price style and one format', () => {
    const billing = app.slice(app.indexOf('id="view-billing"'), app.indexOf('<!-- ══ HOME'));
    for (const amt of ['A$39', 'A$79', 'A$19.99']) {
      expect(billing).toMatch(new RegExp(`<div class="billing-price"[^>]*font-size:1\\.8rem[^>]*>${amt.replace('$', '\\$')}<span[^>]*> a month</span>`));
    }
    expect(billing).not.toContain('/mo AUD');
  });
  test('in-app portal opens ask to return to Billing', () => {
    expect(app).toContain("API('/billing-portal', { method: 'POST', body: JSON.stringify({ returnTo: 'app' }) })");
  });
  test('no store names anywhere in app.html, no store buttons or badges', () => {
    expect(app).not.toMatch(/Woolies|Woolworths|Coles|Aldi|\bIGA\b|Costco|woolworths\.com\.au|coles\.com\.au/i);
    expect(app).not.toMatch(/sl-woolies-link|sl-coles-link|Works with Woolworths/);
  });
});
