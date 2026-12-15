'use strict';

/**
 * Host for Checkout success_url and cancel_url when the caller does not pass one.
 * PUBLIC_BASE_URL lets a non-production deploy use its own origin.
 * Unset, the value is the production origin, so production URLs stay the same.
 */
const PROD_PUBLIC_BASE_URL = 'https://www.fitmunch.com.au';

function publicBaseUrl() {
  const raw = String(process.env.PUBLIC_BASE_URL || '').trim();
  if (!raw) return PROD_PUBLIC_BASE_URL;
  let url;
  try {
    url = new URL(raw);
  } catch (_) {
    return PROD_PUBLIC_BASE_URL;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return PROD_PUBLIC_BASE_URL;
  return url.origin;
}

// The production origin is the historical hard-coded host. Unset, this returns
// that same origin. Set, Checkout built with no host or with that hard-coded
// host uses the configured origin instead.
function checkoutHost(origin) {
  if (!origin || origin === PROD_PUBLIC_BASE_URL) return publicBaseUrl();
  return origin;
}

module.exports = { publicBaseUrl, checkoutHost, PROD_PUBLIC_BASE_URL };
