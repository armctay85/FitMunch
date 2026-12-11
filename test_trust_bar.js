/**
 * Honesty / trust bar for FitMunch PR #5.
 * Each case maps to a paying-customer audit item. Do not weaken these.
 */
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const app = require('./server.js');

function startFreeHrefs(html) {
  const hrefs = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = re.exec(html))) {
    const attrs = match[1];
    const label = match[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (label !== 'Start free') continue;
    const href = /href="([^"]+)"/.exec(attrs);
    if (href) hrefs.push(href[1]);
  }
  return hrefs;
}

describe('Trust bar 1: app is gated', () => {
  it('GET /app.html hides the cockpit until fm-authed and shows a signed-out first run', async () => {
    const res = await request(app).get('/app.html').expect(200);
    expect(res.text).toContain('id="app-gate"');
    expect(res.text).toContain('Build your first week');
    expect(res.text).toContain('id="fr-goal"');
    expect(res.text).toContain('id="fr-weight"');
    expect(res.text).toContain('id="fr-target"');
    expect(res.text).toContain('id="fr-training"');
    expect(res.text).toContain('No card is needed.');
    expect(res.text).toContain('A card is needed for the trial.');
    expect(res.text).toContain('html:not(.fm-authed) .shell');
    expect(res.text).toContain('display:none!important');
    expect(res.text).toContain("classList.add('fm-guest')");
    expect(res.text).toContain("location.hash === '#billing'");
    expect(res.text).toContain("window.location.replace('/login.html?next=billing')");
    expect(res.text).not.toContain("location.replace('/login.html')");
    expect(res.text).toContain("role: 'client'");
    expect(res.text).not.toMatch(/<html[^>]*\bfm-authed\b/);
    const meIdx = res.text.indexOf("API('/auth/me')");
    const authedIdx = res.text.indexOf("classList.add('fm-authed')");
    expect(meIdx).toBeGreaterThan(0);
    expect(authedIdx).toBeGreaterThan(meIdx);
  });

  it('GET /app redirects to the gated app.html surface', async () => {
    await request(app).get('/app').expect(302).expect('Location', '/app.html');
  });
});

describe('Trust bar 2: health does not leak internals', () => {
  it('GET /api/health is ok and only publishes safe fields', async () => {
    const res = await request(app).get('/api/health').expect(200);
    expect(res.body.success).toBe(true);
    expect(res.body.status).toBe('ok');
    expect(res.body.service).toBe('fitmunch');
    expect(Object.keys(res.body).sort()).toEqual(['service', 'status', 'success', 'timestamp']);
    expect(JSON.stringify(res.body)).not.toMatch(/jwt|stripe|gemini|resend|sha|deploy|webhook/i);
  });
});

describe('Trust bar 3: funnel is not a public analytics UI', () => {
  const prevKey = process.env.FM_ANALYTICS_KEY;

  afterEach(() => {
    if (prevKey === undefined) delete process.env.FM_ANALYTICS_KEY;
    else process.env.FM_ANALYTICS_KEY = prevKey;
  });

  it('serves /funnel and /funnel.html as a no-store, noindex shell with no data and refuses ?key', async () => {
    process.env.FM_ANALYTICS_KEY = 'trust-bar-funnel-key';
    for (const p of ['/funnel', '/funnel.html']) {
      const res = await request(app).get(p).expect(200);
      expect(res.text).toContain('Conversion funnel');
      expect(res.text).not.toContain('FM_ANALYTICS_KEY');
      expect(res.text).not.toContain('trust-bar-funnel-key');
      expect(res.headers['x-robots-tag']).toMatch(/noindex/i);
      expect(res.headers['cache-control']).toMatch(/no-store/);
      await request(app).get(p + '?key=trust-bar-funnel-key').expect(400);
    }
    expect(fs.existsSync(path.join(__dirname, 'public/funnel.html'))).toBe(false);
    expect(fs.existsSync(path.join(__dirname, 'private/funnel.html'))).toBe(true);
    const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, 'vercel.json'), 'utf8'));
    expect(vercel.functions['api/index.js'].includeFiles).toBe('private/**/*.html');
    expect(fs.existsSync(path.join(__dirname, 'private/404.html'))).toBe(true);
    expect(fs.existsSync(path.join(__dirname, 'public/404.html'))).toBe(false);
  });

  it('GET /api/analytics/funnel stays unauthorized without the key', async () => {
    process.env.FM_ANALYTICS_KEY = 'trust-bar-funnel-key';
    const res = await request(app).get('/api/analytics/funnel').expect(401);
    expect(res.body.success).toBe(false);
  });
});

describe('Trust bar 4: one Stripe trial story', () => {
  it('live checkout code is a 14-day trial with card collection always', () => {
    const src = fs.readFileSync(path.join(__dirname, 'lib/fitmunch-checkout.js'), 'utf8');
    expect(src).toContain("payment_method_collection: 'always'");
    expect(src).toContain('const TRIAL_PERIOD_DAYS = 14');
    expect(src).toContain('trial_period_days: TRIAL_PERIOD_DAYS');
    expect(src).toContain('adaptive_pricing: { enabled: false }');
    expect(src).toContain("display_name: FITMUNCH_CHECKOUT_BRAND");
    expect(src).toContain("FITMUNCH_CHECKOUT_BRAND = 'FitMunch'");
    expect(src).toContain("'premium':    'price_1ToYrXGMuYRuJYDrwHtvWD1c'");
    expect(src).toContain("STRIPE_CHECKOUT_API_VERSION = '2026-03-25.dahlia'");
    expect(src).toContain("STRIPE_CHECKOUT_LOCALE = 'en-GB'");
    expect(src).toMatch(/rawRequest\(\s*'POST',\s*'\/v1\/checkout\/sessions'/);
    expect(src).not.toMatch(/locale:\s*['"]en-AU['"]/);
    expect(src).not.toContain('delete retry.branding_settings');
    expect(src).not.toMatch(/client hub/i);
    expect(src).not.toMatch(/trial_period_days:\s*(7|21|30)/);
  });

  it('public legal and marketing pages do not invent a post-charge refund window', async () => {
    const pages = ['/refund', '/terms', '/pricing', '/for-pts', '/', '/login.html', '/success.html'];
    for (const route of pages) {
      const res = await request(app).get(route).expect(200);
      expect(res.text).not.toContain('14-day refund window');
      expect(res.text).not.toContain('Refunds are available within 7 days');
      expect(res.text).not.toContain('no credit card');
      expect(res.text).not.toContain('No credit card');
    }
    const refund = await request(app).get('/refund').expect(200);
    expect(refund.text).toContain('Payments are processed with secure card payment.');
    expect(refund.text).toContain('It is not a 14-day refund after a paid charge');
    expect(refund.text).toContain('support@fitmunch.com.au');
    expect(refund.text).toContain('No GST is charged.');
    expect(refund.text).toContain('within 1 business day');
    expect(refund.text).toContain('href="#billing"');
    expect(refund.text).toContain('href="#trial"');
    expect(refund.text).toContain('href="#after-charge"');
    expect(refund.text).toContain('href="#request"');
    expect(refund.text).toContain('href="#processing"');
    expect(refund.text).not.toContain('1-2 business days');
    expect(refund.text).not.toContain('1&ndash;2 business days');
  });
});

describe('Trust bar 5: web app, not store', () => {
  it('homepage and scanner say browser / Add to Home Screen and do not use store badges', async () => {
    const home = await request(app).get('/').expect(200);
    expect(home.text).toContain('web app');
    expect(home.text).toContain('Add to Home Screen');
    expect(home.text).toContain('App Store listing is not live');
    expect(home.text).not.toContain('Download on the App Store');
    expect(home.text).not.toContain('Get it on Google Play');

    const scanner = await request(app).get('/receipt-nutrition-scanner').expect(200);
    expect(scanner.text).toContain('web app');
    expect(scanner.text).toContain('Add to Home Screen');
  });
});

describe('Trust bar 6: public pages do not ship a stand-in haul score', () => {
  const surfaces = ['/haul-teardown', '/receipt-nutrition-scanner', '/pricing', '/'];

  it.each(surfaces)('%s has no sample haul score', async (route) => {
    const res = await request(app).get(route).expect(200);
    expect(res.text).not.toMatch(/92 haul score|haul score 92/i);
    expect(res.text).not.toContain('Score the sample receipt');
    expect(res.text).not.toMatch(/sample wednesday/i);
    expect(res.text).not.toContain('One real Woolworths shop, scanned and scored');
  });
});

describe('Trust bar 6b: homepage proof is the visitor receipt, not a sample shop', () => {
  it('homepage does not embed the sample receipt scorer', async () => {
    const res = await request(app).get('/').expect(200);
    expect(res.text).not.toContain('id="demo-run"');
    expect(res.text).not.toContain('SAMPLE RECEIPT');
    expect(res.text).not.toContain('/api/receipt/demo');
    expect(res.text).toContain('id="first-scan"');
    expect(res.text).not.toContain('Score the sample receipt');
    expect(res.text).not.toContain('Sample Wednesday');
    expect(res.text).not.toContain('92 haul');
    expect(res.text).toContain('not a demo shop');
    expect(res.text).not.toContain('One real Woolworths shop, scanned and scored');
    const pricing = await request(app).get('/pricing').expect(200);
    expect(pricing.text).not.toContain('92 haul');
    expect(pricing.text).not.toContain('92 haul score');
  });
});

describe('Trust bar 7: receipt photo story matches the scanner', () => {
  it('scanner keeps the upload in memory and does not persist the image', () => {
    const src = fs.readFileSync(path.join(__dirname, 'receipt-scanner.js'), 'utf8');
    expect(src).toContain('multer.memoryStorage()');
    expect(src).not.toMatch(/writeFile|createWriteStream|INSERT INTO.*receipt/i);
  });

  it('privacy, terms, FAQ, and support say the photo is discarded on FitMunch servers', async () => {
    const privacy = await request(app).get('/privacy').expect(200);
    expect(privacy.text).toContain('does not keep the original receipt photo');
    expect(privacy.text).not.toContain('Original receipt images are stored securely');

    const terms = await request(app).get('/terms').expect(200);
    expect(terms.text).toContain('does not keep the original receipt photo');

    const scanner = await request(app).get('/receipt-nutrition-scanner').expect(200);
    expect(scanner.text).toContain('does not keep the original photo on our servers');

    const support = await request(app).get('/support').expect(200);
    expect(support.text).toContain('not stored on our servers');
  });
});

describe('Trust bar 8: Start free does not force Premium Stripe', () => {
  it('register aliases omit plan=premium unless the request asked for it', async () => {
    await request(app).get('/register').expect(301).expect('Location', '/login.html#register');
    await request(app).get('/signup').expect(301).expect('Location', '/login.html#register');
    await request(app).get('/register?plan=premium').expect(301).expect('Location', '/login.html?plan=premium#register');
  });

  it('homepage Start free links do not set plan=premium', async () => {
    const home = await request(app).get('/').expect(200);
    const hrefs = startFreeHrefs(home.text);
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(href).not.toMatch(/[?&]plan=premium\b/);
    }
  });

  it('login without a plan is a free account, not an immediate Stripe checkout', async () => {
    const login = await request(app).get('/login.html').expect(200);
    expect(login.text).toContain('id="free-intent"');
    expect(login.text).toContain('This creates a free account. No card and no payment');
    expect(login.text).toContain('Create Free Account');
    expect(login.text).toMatch(/if \(!plan\) \{[\s\S]*\/api\/checkout/);
    // Vercel serves this file for every query. Premium and free start hidden.
    // JS shows the free-account block when next is not billing.
    expect(login.text).toContain('id="premium-intent" style="display:none;');
    expect(login.text).toContain('id="free-intent" style="display:none;');
    expect(login.text).toContain('id="billing-intent" style="display:block;');
    expect(login.text).toContain("if (freeBanner) freeBanner.style.display = 'block'");
    expect(login.text).toContain("if (billingBanner) billingBanner.style.display = 'none'");
  });

  it('next=billing is the same static file, with the card line visible and the other banners hidden', async () => {
    const plain = await request(app).get('/login.html').expect(200);
    const login = await request(app).get('/login.html?next=billing').expect(200);
    expect(login.headers['referrer-policy']).toBe('no-referrer');
    expect(login.text).toBe(plain.text);
    expect(login.text).toContain('Sign in to open Billing and update your card.');
    expect(login.text).toContain('id="billing-intent" style="display:block;');
    expect(login.text).toContain('id="free-intent" style="display:none;');
    expect(login.text).toContain('id="premium-intent" style="display:none;');
    expect(login.text).toContain("urlParams.get('next') === 'billing'");
    expect(login.text).toContain("window.location.href = '/app.html#billing'");
  });
});

describe('Trust bar 10: stranger first run is their receipt', () => {
  it('homepage first screen sells the health engine, not a receipt camera', async () => {
    const home = await request(app).get('/').expect(200);
    const fold = home.text.split('<div class="fold">')[1].split('</div>\n\n<section')[0];
    const hero = home.text.split('<header class="hero">')[1].split('</header>')[0];
    expect(fold).toContain('class="trial-bar"');
    expect(fold).toContain('data-fm-price="premiumMonthly"');
    expect(fold).toContain('A$19.99 a month');
    expect(fold).toContain('Cancel anytime');
    expect(hero).toContain('Your week of meals, planned to your macros.');
    expect(hero).toContain('Set a goal. FitMunch plans 7 days of meals and training, writes the shopping list and scores your receipt.');
    expect(hero).toContain('Start the 14-day trial');
    expect(hero).toContain('href="/login.html?plan=premium#register"');
    expect(hero).not.toContain('href="/pricing"');
    expect(hero).toContain('src="/assets/fm-app-week.webp"');
    expect(hero).not.toContain('$19.99');
    expect(hero).not.toMatch(/photograph your receipt/i);
    expect(hero).not.toMatch(/viewfinder|getUserMedia|capture=/i);
    expect(hero).not.toMatch(/HealthKit|Apple Watch|Health Connect|Stripe Link/i);
    expect(hero).not.toContain('Take a photo');
    expect(hero).not.toContain('#first-scan');
    expect(hero).not.toContain('Try a sample haul');
    expect(hero).not.toContain('/demo');
    expect(home.text).toContain('id="first-scan"');
    expect(home.text).toContain('data-first-scan');
    expect(home.text).toContain('/js/fm-first-scan.js');
    expect(home.text).toContain('data-fm-price="premiumMonthly"');
    expect(home.text).toContain('A$19.99 a month');
    expect(home.text).toContain('Start the 14-day trial');
    const trialHrefs = [];
    const trialRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let trialMatch;
    while ((trialMatch = trialRe.exec(home.text))) {
      const label = trialMatch[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      if (label !== 'Start the 14-day trial') continue;
      const href = /href="([^"]+)"/.exec(trialMatch[1]);
      if (href) trialHrefs.push(href[1]);
    }
    expect(trialHrefs.length).toBeGreaterThan(0);
    for (const href of trialHrefs) {
      expect(href).toBe('/login.html?plan=premium#register');
    }
    expect(home.text).toContain('YOUR HAUL SCORE');
    expect(home.text).toContain('Tonight from this shop');
    expect(home.text).toContain('not a demo shop');
    expect(home.text.indexOf('id="loop"')).toBeLessThan(home.text.indexOf('id="first-scan"'));
    expect(home.text).toContain('Fitness Butler');
    expect(home.text).toContain('Commit to the week. We write the trolley; you check out.');
    expect(home.text).toContain('You check out at the supermarket.');
    expect(home.text).toContain('>Commit</h3>');
    expect(home.text).toContain('>The trolley</h3>');
    expect(home.text).toContain('>Cook and train</h3>');
    expect(home.text).not.toMatch(/Stripe Link|link\.stripe/i);
    expect(home.text).not.toMatch(/logo\.stripe\.com|link-logo/i);
  });

  it('pricing Free does not claim unlimited weekly AI plans', async () => {
    const res = await request(app).get('/pricing').expect(200);
    expect(res.text).not.toContain('Unlimited weekly AI plans');
    expect(res.text).toContain('Free includes AI actions a month');
    expect(res.text).not.toContain('Limited AI actions per month');
    expect(res.text).toContain('Counted in the monthly allowance');
    expect(res.text).toContain('data-fm-price="premiumMonthly"');
    expect(res.text).toContain('data-fm-price="coach39Monthly"');
    expect(res.text).toContain('data-fm-price="coach79Monthly"');
    expect(res.text).toContain('up to 10 clients');
    expect(res.text).toContain('14-day trial');
    expect(res.text).toContain('data-fm-price="premiumAmount"');
    const pricingMeta = res.text.match(/<meta name="description" content="([^"]*)"/);
    expect(pricingMeta[1]).not.toMatch(/\$|\b\d+\.\d{2}\b/);
    expect(res.text).toContain('No GST is charged.');
    expect(res.text).toContain('href="/terms"');
    expect(res.text).toContain('within 1 business day');
    expect(res.text).not.toContain('Most popular');
  });

  it('haul teardown hero sends the stranger to photograph their own receipt', async () => {
    const res = await request(app).get('/haul-teardown').expect(200);
    expect(res.text).toContain('Photograph your receipt');
    expect(res.text).toContain('href="/#first-scan"');
    expect(res.text).not.toContain('Scan a receipt free');
  });

  it('scanner landing leads with photograph, not the sample haul', async () => {
    const res = await request(app).get('/receipt-nutrition-scanner').expect(200);
    expect(res.text).toContain('Photograph your receipt');
    expect(res.text).toContain('href="/#first-scan"');
    expect(res.text).not.toContain('data-fm-track="scanner_demo"');
  });
});

describe('Trust bar 9: no invented ABN', () => {
  it('contact, terms, and refund do not invent an ABN, ACN, or street address', async () => {
    for (const route of ['/contact', '/terms', '/refund', '/privacy']) {
      const res = await request(app).get(route).expect(200);
      expect(res.text).not.toMatch(/\bABN\b/);
      expect(res.text).not.toMatch(/\bACN\b/);
      expect(res.text).toContain('support@fitmunch.com.au');
    }
  });
});
