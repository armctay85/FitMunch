'use strict';
// Billing view shows subscriber state. Follows test_app_home_paint.js.
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, 'public/app.html'), 'utf8');

function sliceFn(name) {
  const start = html.indexOf('\nasync function ' + name + '(');
  const from = start >= 0 ? start : html.indexOf('\nfunction ' + name + '(');
  if (from < 0) throw new Error('missing ' + name);
  return html.slice(from + 1, html.indexOf('\n}\n', from) + 3);
}

function el(text) {
  return {
    textContent: text,
    hidden: false,
    style: { display: '' },
    disabled: false,
    className: 'btn btn-green',
    dataset: {},
    attrs: { onclick: "startCheckout('premium', this)" },
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; },
  };
}

function setup(user) {
  const els = {
    'billing-premium-cta': el('Start Premium trial'),
    'billing-premium-note': el('Opens secure card payment'),
    'billing-free-cta': el('Current free plan'),
    'billing-free-card': el(''),
  };
  const title = el('Upgrade to Premium');
  const sub = el('Unlimited scans.');
  const document = {
    getElementById: (id) => els[id] || null,
    querySelector: (sel) => (sel.endsWith('.view-title') ? title : sub),
  };
  const src = ['trialEndPhrase', 'paintBillingSubscriber'].map(sliceFn).join('\n');
  const S = { user };
  const paint = new Function('document', 'S', src + '\nreturn paintBillingSubscriber;')(document, S);
  return { els, title, sub, paint, S };
}

describe('billing view for subscribers', () => {
  it('hides Start Premium trial and shows current plan when tier is premium', () => {
    const t = setup({ subscriptionTier: 'premium', subscriptionStatus: 'active' });
    t.paint();
    const cta = t.els['billing-premium-cta'];
    expect(cta.textContent).not.toBe('Start Premium trial');
    expect(cta.textContent).toBe('Current plan');
    expect(cta.disabled).toBe(true);
    expect(cta.attrs.onclick).toBeUndefined();
    expect(t.els['billing-free-cta'].style.display).toBe('none');
    expect(t.els['billing-free-card'].style.display).toBe('none');
    expect(t.title.textContent).toBe('Your Premium plan');
  });

  it('treats legacy starter and pro tiers as subscribers with neutral copy', () => {
    const s = setup({ subscriptionTier: 'starter', subscriptionStatus: 'active' });
    s.paint();
    expect(s.els['billing-premium-cta'].textContent).not.toBe('Start Premium trial');
    expect(s.els['billing-free-cta'].style.display).toBe('none');
    expect(s.els['billing-free-card'].style.display).toBe('none');
    expect(s.title.textContent).toBe('Your current plan');
    expect(s.sub.textContent).not.toContain('Premium');
    const p = setup({ subscriptionTier: 'pro', subscriptionStatus: 'active' });
    p.paint();
    expect(p.els['billing-premium-cta'].textContent).not.toBe('Start Premium trial');
    expect(p.els['billing-free-cta'].style.display).toBe('none');
    expect(p.els['billing-free-card'].style.display).toBe('none');
    expect(p.title.textContent).toBe('Your current plan');
    expect(p.sub.textContent).not.toContain('Premium');
  });

  it('keeps Start Premium trial for free users', () => {
    const t = setup({ subscriptionTier: 'free' });
    t.paint();
    const cta = t.els['billing-premium-cta'];
    expect(cta.textContent).toBe('Start Premium trial');
    expect(cta.disabled).toBe(false);
    expect(cta.attrs.onclick).toContain('startCheckout');
    expect(t.title.textContent).toBe('Upgrade to Premium');
    expect(t.els['billing-free-cta'].style.display).toBe('block');
    expect(t.els['billing-free-card'].style.display).not.toBe('none');
  });

  it('shows the trial end date when trialing', () => {
    const t = setup({ subscriptionTier: 'premium', subscriptionStatus: 'trialing', trialEndsAt: '2027-01-10T00:00:00.000Z' });
    t.paint();
    expect(t.els['billing-premium-cta'].textContent).toBe('Current plan (trial)');
    expect(t.sub.textContent).toContain('Your trial ends on Sunday 10 January');
  });

  it('restores the free view if the user drops back to free', () => {
    const t = setup({ subscriptionTier: 'premium', subscriptionStatus: 'active' });
    t.paint();
    t.S.user = { subscriptionTier: 'free' };
    t.paint();
    expect(t.els['billing-premium-cta'].textContent).toBe('Start Premium trial');
    expect(t.els['billing-free-card'].style.display).not.toBe('none');
  });

  it('has the real markup ids the paint function targets', () => {
    expect(html).toContain('id="billing-premium-cta"');
    expect(html).toContain('id="billing-premium-note"');
    expect(html).toContain('id="billing-free-cta"');
    expect(html).toContain('id="billing-free-card"');
  });

  it('keeps the update-card path and the coach loader wired', () => {
    expect(html).toContain('id="billing-update-card"');
    expect(html).toMatch(/paintBillingSubscriber\(\); loadBillingUsage\(\); loadCoachBilling\(\);/);
  });
});
