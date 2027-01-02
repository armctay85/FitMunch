/**
 * @jest-environment jsdom
 *
 * FitMunch run 2 (money path): an active subscriber can find Billing and cancel.
 * The real app.html markup is loaded into jsdom. The two nav/billing functions
 * are cut out of the real page script and run against that markup.
 */
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, 'public/app.html'), 'utf8');

function body() {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return doc;
}
function cut(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  const b = src.indexOf(endMarker, a);
  if (a < 0 || b < 0) throw new Error(`marker not found: ${startMarker}`);
  return src.slice(a, b);
}

describe('F1 client navigation has Billing', () => {
  const doc = body();

  test('client sidebar has a Billing item that opens nav(billing); trainer sidebar is unchanged', () => {
    const btn = doc.querySelector('#sidebar-client [data-nav="billing"]');
    expect(btn).toBeTruthy();
    expect(btn.textContent.trim()).toBe('Billing');
    expect(btn.getAttribute('onclick')).toBe("nav('billing')");
    expect(doc.querySelectorAll('#sidebar-pt #nav-billing')).toHaveLength(1);
    expect(doc.querySelectorAll('[id="nav-billing"]')).toHaveLength(1);
  });

  test('plan badge is a keyboard reachable button that opens Billing', () => {
    const badge = doc.getElementById('nav-plan-badge');
    expect(badge.getAttribute('role')).toBe('button');
    expect(badge.getAttribute('tabindex')).toBe('0');
    expect(badge.getAttribute('onclick')).toBe("nav('billing')");
    expect(badge.getAttribute('onkeydown')).toMatch(/Enter/);
    expect(badge.getAttribute('onkeydown')).toMatch(/nav\('billing'\)/);
    expect(badge.getAttribute('aria-label')).toMatch(/open Billing/);
  });

  test('rendered mobile nav for a client subscriber lists Billing and Support, and Sign Out', () => {
    document.body.innerHTML = '<div id="mob-nav-items"></div><div id="mob-nav-more"></div><button id="mob-nav-portal-home"></button>';
    const script = html.match(/<script>([\s\S]*?)<\/script>/g).join('\n');
    const fnSrc = cut(script, 'function setupMobileNav(role) {', 'function toggleMobMore()');
    const run = new Function('S', 'fmIco', 'escapeHtml', `${fnSrc}; return setupMobileNav;`);
    const S = { role: 'client', user: { subscriptionTier: 'premium', subscriptionStatus: 'active' } };
    run(S, () => '', (s) => String(s))('client');
    const more = document.getElementById('mob-nav-more');
    const labels = [...more.querySelectorAll('button')].map((b) => b.textContent.trim());
    expect(labels).toContain('Billing');
    expect(labels).toContain('Support');
    expect(labels).toContain('Privacy');
    const billing = [...more.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Billing');
    expect(billing.getAttribute('onclick')).toBe("mobNav('billing')");
    const support = [...more.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Support');
    expect(support.getAttribute('onclick')).toContain('/support');
  });

  test('the trainer More list gains no new entries', () => {
    const script = html.match(/<script>([\s\S]*?)<\/script>/g).join('\n');
    const ptMore = cut(script, 'const ptMore = [', 'const clientMain');
    expect((ptMore.match(/id:'billing'/g) || [])).toHaveLength(1);
    expect(ptMore).not.toContain("label:'Support'");
  });
});

describe('F1 Billing view controls', () => {
  const script = html.match(/<script>([\s\S]*?)<\/script>/g).join('\n');

  function paint(user) {
    document.body.innerHTML = '';
    const doc = body();
    document.body.innerHTML = doc.getElementById('view-billing').outerHTML;
    // The functions read these ids; give them the extra nodes they expect.
    const fnSrc = cut(script, 'function paintBillingSubscriber() {', 'const CHAT = {');
    const run = new Function('S', 'trialEndPhrase', `${fnSrc}; return paintBillingSubscriber;`);
    run({ user }, () => 'Friday 14 November')();
  }

  test('keeps the update card button and its id', () => {
    const doc = body();
    const card = doc.getElementById('billing-update-card');
    expect(card.textContent.trim()).toBe('Update your card');
    expect(card.getAttribute('onclick')).toBe('openBillingPortal(this)');
  });

  test('active Stripe subscriber sees Manage subscription and Cancel subscription', () => {
    paint({ subscriptionTier: 'premium', subscriptionStatus: 'active', hasStripeSubscription: true });
    const row = document.getElementById('billing-manage-row');
    expect(row.hidden).toBe(false);
    expect(document.getElementById('billing-manage-sub').textContent.trim()).toBe('Manage subscription');
    expect(document.getElementById('billing-manage-sub').getAttribute('onclick')).toBe('openBillingPortal(this)');
    const cancel = document.getElementById('billing-cancel-sub');
    expect(cancel.textContent.trim()).toBe('Cancel subscription');
    expect(cancel.getAttribute('onclick')).toContain('cancelIntent: true');
  });

  test('trialing customer sees them too', () => {
    paint({ subscriptionTier: 'premium', subscriptionStatus: 'trialing', trialEndsAt: '2027-01-14T00:00:00Z', hasStripeSubscription: true });
    expect(document.getElementById('billing-manage-row').hidden).toBe(false);
    expect(document.getElementById('billing-appstore-row').hidden).toBe(true);
  });

  test('Coach subscriber with a Stripe subscription sees Manage and Cancel too', () => {
    paint({ subscriptionTier: 'premium', hasStripeSubscription: true, hasAppStoreSubscription: false });
    expect(document.getElementById('billing-manage-row').hidden).toBe(false);
    expect(document.getElementById('billing-cancel-sub').getAttribute('onclick')).toContain('cancelIntent: true');
  });

  test('App Store (RevenueCat) subscriber sees Manage in App Store, not Manage or Cancel', () => {
    paint({ subscriptionTier: 'premium', hasStripeSubscription: false, hasAppStoreSubscription: true });
    expect(document.getElementById('billing-manage-row').hidden).toBe(true);
    const row = document.getElementById('billing-appstore-row');
    expect(row.hidden).toBe(false);
    const link = document.getElementById('billing-appstore-manage');
    expect(link.textContent.trim()).toBe('Manage in App Store');
    expect(link.getAttribute('href')).toBe('https://apps.apple.com/account/subscriptions');
  });

  test('comped or sandbox user (premium access, no Stripe, no App Store) sees neither', () => {
    paint({ subscriptionTier: 'premium', hasStripeSubscription: false, hasAppStoreSubscription: false });
    expect(document.getElementById('billing-manage-row').hidden).toBe(true);
    expect(document.getElementById('billing-appstore-row').hidden).toBe(true);
  });

  test('older payloads without the new fields show no Manage or Cancel', () => {
    paint({ subscriptionTier: 'premium', subscriptionStatus: 'active' });
    expect(document.getElementById('billing-manage-row').hidden).toBe(true);
  });

  test('free user does not see them, and the free view is intact', () => {
    paint({ subscriptionTier: 'free' });
    expect(document.getElementById('billing-manage-row').hidden).toBe(true);
    expect(document.getElementById('billing-appstore-row').hidden).toBe(true);
    expect(document.getElementById('billing-update-card')).toBeTruthy();
    expect(document.getElementById('billing-premium-cta').disabled).toBe(false);
  });

  test('billing view links to /support and cancel sends cancelIntent through the existing route', () => {
    expect(html).toMatch(/id="view-billing"[\s\S]*href="\/support"/);
    const fn = cut(script, 'async function openBillingPortal(button, opts) {', 'async function loadBillingUsage');
    expect(fn).toContain("API('/billing-portal', { method: 'POST', body: JSON.stringify({ returnTo: 'app' }) })");
    expect(fn).toContain("JSON.stringify({ returnTo: 'app', cancelIntent: true })");
  });

  test('added lines are ASCII', () => {
    const added = html.split('\n').filter((l) => /billing-manage-row|billing-manage-sub|billing-cancel-sub|Need a hand|returnTo: 'app', cancelIntent/.test(l));
    expect(added.length).toBeGreaterThan(3);
    for (const l of added) expect(l).toMatch(/^[\x20-\x7e\t]*$/);
  });
});
