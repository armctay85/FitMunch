'use strict';

const { buildSubscriptionCheckoutParams, buildCardSetupCheckoutParams } = require('./lib/fitmunch-checkout');

describe('checkout success_url base', () => {
  const prev = process.env.PUBLIC_BASE_URL;
  afterEach(() => {
    if (prev === undefined) delete process.env.PUBLIC_BASE_URL;
    else process.env.PUBLIC_BASE_URL = prev;
  });

  it('is the production origin when PUBLIC_BASE_URL is unset', () => {
    delete process.env.PUBLIC_BASE_URL;
    const sub = buildSubscriptionCheckoutParams({ customerId: 'cus', priceId: 'price_x', plan: 'premium' });
    const setup = buildCardSetupCheckoutParams({ customerId: 'cus', priceId: 'price_x', plan: 'premium' });
    expect(sub.success_url).toBe('https://www.fitmunch.com.au/app.html?subscribed=1');
    expect(setup.success_url).toBe('https://www.fitmunch.com.au/success.html?session_id={CHECKOUT_SESSION_ID}');
  });

  it('uses PUBLIC_BASE_URL when it is set', () => {
    process.env.PUBLIC_BASE_URL = 'https://preview.example.com/ignored-path';
    const sub = buildSubscriptionCheckoutParams({ customerId: 'cus', priceId: 'price_x', plan: 'premium' });
    const setup = buildCardSetupCheckoutParams({ customerId: 'cus', priceId: 'price_x', plan: 'premium-annual' });
    expect(sub.success_url).toBe('https://preview.example.com/app.html?subscribed=1');
    expect(setup.success_url).toBe('https://preview.example.com/success.html?session_id={CHECKOUT_SESSION_ID}');
    const hardcoded = buildSubscriptionCheckoutParams({
      customerId: 'cus',
      priceId: 'price_x',
      plan: 'premium',
      origin: 'https://www.fitmunch.com.au',
    });
    expect(hardcoded.success_url).toBe('https://preview.example.com/app.html?subscribed=1');
    const apex = buildSubscriptionCheckoutParams({
      customerId: 'cus',
      priceId: 'price_x',
      plan: 'premium',
      origin: 'https://fitmunch.com.au',
    });
    expect(apex.success_url).toBe('https://fitmunch.com.au/app.html?subscribed=1');
  });
});
