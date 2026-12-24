'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const app = require('./server');

// public/login.html at main 8d486f9 (PR 270) plus the existing-account ?invite= login fix,
// plus the Bolt-On 2 PR A branded invite header (?invite= practice name, accent and logo),
// plus the Bolt-On 2 polish: a valid ?invite= opens the Create Account tab,
// plus PR #309: optional unticked SIGNUP_CONSENT_LABEL email-consent checkbox on signup.
// The card-update page is a separate file, so this one stays pinned to that.
const MAIN_LOGIN_SHA = '478c219098b92befd04f02876a0d9e5983278f1331208b1be9c008227113b6bd';

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

describe('card update sign-in is a static page', () => {
  it('public/login.html matches the pinned Bolt-On 2 PR A hash', () => {
    const local = fs.readFileSync(path.join(__dirname, 'public/login.html'));
    expect(sha256(local)).toBe(MAIN_LOGIN_SHA);
  });

  it('vercel.json redirects /login.html?next=billing to the static billing page', () => {
    const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, 'vercel.json'), 'utf8'));
    expect(vercel.routes).toBeUndefined();
    expect(Array.isArray(vercel.redirects)).toBe(true);
    expect(Array.isArray(vercel.rewrites)).toBe(true);
    expect(vercel.redirects).toEqual(expect.arrayContaining([
      {
        source: '/login.html',
        has: [{ type: 'query', key: 'next', value: 'billing' }],
        destination: '/login-billing.html?next=billing',
        statusCode: 302,
      },
      {
        source: '/login.html',
        has: [
          { type: 'query', key: 'next', value: 'billing' },
          { type: 'query', key: 'intent', value: 'cancel' },
        ],
        destination: '/login-billing.html?next=billing&intent=cancel',
        statusCode: 302,
      },
    ]));
  });

  it('login-billing.html shows the card line and has no free-account or A$19.99 text', () => {
    const html = fs.readFileSync(path.join(__dirname, 'public/login-billing.html'), 'utf8');
    expect(html).toContain('Sign in to open Billing and update your card.');
    expect(html).toContain("window.location.href = billingHome()");
    expect(html).toContain("return '/app.html#billing'");
    expect(html).toContain("return '/app.html?cancelIntent=1#billing'");
    expect(html).not.toMatch(/free-account/i);
    expect(html).not.toContain('Free account');
    expect(html).not.toContain('This creates a free account');
    expect(html).not.toContain('A$19.99');
  });

  it('Express redirects next=billing to that page and leaves plain login.html alone', async () => {
    const billing = await request(app).get('/login.html?next=billing').redirects(0);
    expect(billing.status).toBe(302);
    expect(billing.headers.location).toBe('/login-billing.html?next=billing');
    const cancel = await request(app).get('/login.html?next=billing&intent=cancel').redirects(0);
    expect(cancel.status).toBe(302);
    expect(cancel.headers.location).toBe('/login-billing.html?next=billing&intent=cancel');
    const plain = await request(app).get('/login.html').expect(200);
    expect(plain.text).toContain('id="free-intent"');
    expect(plain.text).not.toContain('Sign in to open Billing and update your card.');
    const page = await request(app).get('/login-billing.html').expect(200);
    expect(page.text).toContain('Sign in to open Billing and update your card.');
    expect(page.headers['referrer-policy']).toBe('no-referrer');
  });
});
