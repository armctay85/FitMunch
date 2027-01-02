require('dotenv').config();
const { installLogRedaction } = require('./lib/url-redact');
installLogRedaction();
const express = require('express');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const helmet = require('helmet');
const { sendApiError, GENERIC_API_ERROR, isInternalLeak } = require('./lib/public-error');
const { attachApiJsonSanitizer, sendStripeJson } = require('./lib/sanitize-api-json');
const { webhookHandlerErrorLabel } = require('./lib/log-redact');
const { hitRateCounter } = require('./lib/shared-counters');
const { CONTENT_SECURITY_POLICY, PERMISSIONS_POLICY, X_FRAME_OPTIONS } = require('./lib/security-headers');
const {
  isPrivatePath,
  isMarketingDocument,
  normalizePath,
  lockNoStore,
  applyDocumentCache,
  applyFileCache,
  applyMarketingCache,
} = require('./lib/http-cache');
const {
  PREMIUM_MONTHLY_LABEL,
  PREMIUM_AMOUNT_LABEL,
  PREMIUM_ANNUAL_LABEL,
  PREMIUM_MONTHLY_AMOUNT,
  PREMIUM_CURRENCY,
  COACH_39_AMOUNT_LABEL,
  COACH_39_MONTHLY_LABEL,
  COACH_79_AMOUNT_LABEL,
  COACH_79_MONTHLY_LABEL,
} = require('./lib/public-prices');
const { webhookErrorFields, isTransientWebhookError } = require('./lib/webhook-error');
const stripeEvents = require('./lib/stripe-events');
const stripeWebhook = require('./lib/stripe-webhook');
const resendInbound = require('./lib/resend-inbound');
require('./lib/guest-claim').warnMissingGuestClaimSecret();
// Custom domain configuration (simplified for Replit)
const configureCustomDomain = (app) => {
  // One trusted hop only when we are actually behind Railway or Vercel (or
  // TRUST_PROXY=1 is set for another proxy). req.ip is then the address that
  // hop appended. Run directly, client X-Forwarded-For is ignored.
  app.set('trust proxy', behindTrustedProxy() ? 1 : false);
};
function behindTrustedProxy(env = process.env) {
  if (env.TRUST_PROXY === '0' || env.TRUST_PROXY === 'false') return false;
  return Boolean(env.VERCEL || env.RAILWAY_ENVIRONMENT || env.TRUST_PROXY);
}
// Initialize Stripe only if key is available
let stripe = null;
if (process.env.STRIPE_SECRET_KEY) {
  stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
} else {
  console.log('Warning: STRIPE_SECRET_KEY not found. Stripe functionality will be disabled.');
}

const app = express();

// Activation day7_return. Header check only; the write is scheduled and
// never awaited. Invalid tokens are ignored here (the route still decides auth).
const { noteAuthenticatedRequest } = require('./lib/activation-events');
app.use((req, res, next) => {
  try { noteAuthenticatedRequest(req); } catch (_) { /* tracking must not affect the request */ }
  next();
});

app.use(attachApiJsonSanitizer);

const parseAllowedOrigins = () => {
  const configured = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean)
    : [];

  const defaults = [
    'https://fitmunch.com.au',
    'https://www.fitmunch.com.au',
    'http://localhost:5000',
    'http://localhost:3000',
    'http://127.0.0.1:5000',
  ];

  if (process.env.VERCEL_URL) {
    defaults.push(`https://${process.env.VERCEL_URL.replace(/^https?:\/\//, '')}`);
  }
  ['VERCEL_BRANCH_URL', 'VERCEL_PROJECT_PRODUCTION_URL'].forEach((key) => {
    const raw = process.env[key];
    if (!raw) return;
    const normalized = raw.startsWith('http') ? raw : `https://${raw}`;
    try {
      defaults.push(new URL(normalized).origin);
    } catch (_) {
      /* ignore */
    }
  });

  return Array.from(new Set([...defaults, ...configured]));
};

const allowedOrigins = parseAllowedOrigins();

// Security: Enhanced Helmet configuration with Replit preview support
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' }, // Allow external fonts
  frameguard: { action: 'deny' },
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true
  },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));

// Helmet sets strict-origin-when-cross-origin. On Vercel that header wins over
// vercel.json for function responses, including the /login 301. Override it
// for the login page before anything else writes the response.
const NO_REFERRER_PATH = /^\/login(?:-billing)?(?:\.html)?\/?$/i;
app.use((req, res, next) => {
  if (NO_REFERRER_PATH.test(req.path)) res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// Enable CORS with explicit origin allowlist (credentials-safe)
app.use(cors({
  origin: (origin, callback) => {
    // Allow non-browser clients / same-origin requests without Origin header.
    if (!origin) {
      return callback(null, true);
    }

    if (process.env.NODE_ENV !== 'production') {
      return callback(null, true);
    }

    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    console.warn(`CORS blocked origin: ${origin}`);
    return callback(null, false);
  },
  credentials: true,
  maxAge: 86400
}));
// Compression must be registered before static file serving
const compression = require('compression');
app.use(compression({
  level: 6,
  threshold: 1024,
  filter: (req, res) => {
    if (req.headers['x-no-compression']) {
      return false;
    }
    return compression.filter(req, res);
  }
}));

// Serve only essential static files from public directory for security.
// Absolute path so Vercel serverless cwd doesn't matter.
const PUBLIC_DIR = path.join(__dirname, 'public');


// CSP, X-Frame-Options and Permissions-Policy go on every response, including the /funnel 401s.
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  res.setHeader('X-Frame-Options', X_FRAME_OPTIONS);
  res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
  next();
});

// Private analytics UI is not a public page. The file lives outside public/
// so the CDN cannot serve it. Both paths serve the same no-store, noindex shell.
const FUNNEL_PAGE = path.join(__dirname, 'private/funnel.html');

app.use((req, res, next) => {
  const pathOnly = (req.path || '').replace(/\/$/, '') || '/';
  if (pathOnly !== '/funnel' && pathOnly !== '/funnel.html') return next();
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.set('Cache-Control', 'private, no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.query && Object.prototype.hasOwnProperty.call(req.query, 'key')) {
    return res.status(400).type('text/plain').send('Send the analytics key in the x-fm-analytics-key header, not the URL.');
  }
  // The page is a static shell with no data and checks no key, so it cannot be
  // used to guess the key. It asks for the key, keeps it in sessionStorage and
  // sends it as a header to /api/analytics/funnel, which is gated and limited.
  return res.sendFile(FUNNEL_PAGE);
});

// Marketing HTML and static assets are the same for every visitor, so the
// Vercel CDN may cache them. Personal, auth, API and checkout responses are
// locked to no-store even if a handler later asks for a public cache.
app.use((req, res, next) => {
  if (isPrivatePath(req.path)) {
    lockNoStore(res);
    return next();
  }
  if ((req.method === 'GET' || req.method === 'HEAD') && isMarketingDocument(req.path)) {
    applyDocumentCache(res, req.path);
  }
  next();
});

// public/404.html would be a CDN 200. The page lives beside the funnel shell
// and this route answers 404 before static files or the catch-all.
const NOT_FOUND_PAGE = path.join(__dirname, 'private', '404.html');
app.use((req, res, next) => {
  const pathOnly = normalizePath(req.path);
  if (pathOnly !== '/404' && pathOnly !== '/404.html') return next();
  res.setHeader('Cache-Control', 'no-store');
  res.status(404).sendFile(NOT_FOUND_PAGE);
});

// Vercel serves public/login.html before any rewrite, so the card-update
// URL redirects to the static billing sign-in page. Same rule as vercel.json.
app.get('/login.html', (req, res, next) => {
  if (!req.query || req.query.next !== 'billing') return next();
  const query = req.query.intent === 'cancel' ? '?next=billing&intent=cancel' : '?next=billing';
  res.redirect(302, '/login-billing.html' + query);
});

app.use(express.static(PUBLIC_DIR, {
  etag: true,
  index: 'index.html',
  setHeaders: (res, filePath) => {
    applyFileCache(res, filePath);
    if (
      filePath.endsWith(`${path.sep}login.html`) || filePath.endsWith('/login.html') ||
      filePath.endsWith(`${path.sep}login-billing.html`) || filePath.endsWith('/login-billing.html') ||
      filePath.endsWith(`${path.sep}success.html`) || filePath.endsWith('/success.html')
    ) {
      res.setHeader('Referrer-Policy', 'no-referrer');
    }
    // login.html is pinned byte-for-byte, so its noindex lives in a header, not a meta tag.
    if (filePath.endsWith(`${path.sep}login.html`) || filePath.endsWith('/login.html')) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    }
  }
}));

// Explicit root — Vercel rewrites can normalize "/" so static fallthrough may miss it.
app.get('/', (req, res) => {
  applyDocumentCache(res, '/');
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// Configure custom domain support
configureCustomDomain(app);

// Stripe webhooks must see the raw request body. Register this before global JSON parsing.
app.use('/api/stripe/webhook', express.raw({ type: 'application/json' }));
// Resend inbound webhooks are Svix-signed over the raw body. Same rule.
app.use('/api/resend-inbound', express.raw({ type: 'application/json', limit: '1mb' }));

// Add body size limits for security and parse JSON/URL-encoded data
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// Rate limiting for API endpoints
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
// Every limiter keys on req.ip, never on a hand-parsed X-Forwarded-For.
// trust proxy is 1 only behind a known proxy (configureCustomDomain), so
// req.ip is the right-most hop that proxy appended; run directly it is the
// socket address. ipKeyGenerator normalises IPv6 for express-rate-limit v8+.
const rateLimitKey = (req) => ipKeyGenerator(req.ip || 'unknown');

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 500,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey,
});

app.use('/api/', apiLimiter);

// Strict limiter ONLY on login + register — NOT on /me (called on every page load)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20, // 20 attempts per 15 min per real IP
  message: 'Too many login attempts, please try again in 15 minutes.',
  keyGenerator: rateLimitKey,
});

app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);

// ── STRIPE WEBHOOK (raw body BEFORE json parser) ──────────────────────────────
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  const sig = req.headers['stripe-signature'];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!stripe) return res.status(503).send('Stripe not configured');
  if (!webhookSecret) {
    console.warn('[webhook] signing secret is not set');
    return res.status(400).send('Webhook is not configured');
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
  } catch (err) {
    console.error('Webhook sig failed:', err && err.type);
    return res.status(400).send('Invalid signature');
  }

  let fitmunch = false;
  try {
    fitmunch = await stripeWebhook.eventIsFitMunch(event, stripe);
  } catch (err) {
    return finishWebhook(res, err, event);
  }
  if (!fitmunch) {
    console.log('ignored: other product');
    return res.json({ received: true });
  }

  let claim;
  try {
    claim = await stripeEvents.claimStripeEvent(event && event.id, event && event.type);
  } catch (err) {
    console.error('Webhook handler error:', ...webhookErrorFields(err));
    return res.status(500).send('Handler error');
  }
  if (claim.alreadyProcessed) return res.json({ received: true });
  if (!claim.proceed) return res.status(409).json({ received: false });

  try {
    await stripeWebhook.dispatchStripeEvent(event, stripe);
    await stripeEvents.markStripeEventProcessed(event && event.id);
  } catch (err) {
    return finishWebhook(res, err, event);
  }
  res.json({ received: true });
});

function finishWebhook(res, err, event) {
  console.error('Webhook handler error:', webhookHandlerErrorLabel(err));
  if (isTransientWebhookError(err)) {
    return stripeEvents.releaseStripeEvent(event && event.id)
      .catch((releaseErr) => {
        console.error('Webhook handler error:', ...webhookErrorFields(releaseErr));
      })
      // Count WEBHOOK_RETRY per event; repeated retries log and alert once.
      .then(() => require('./lib/webhook-retry-alert').noteWebhookRetry(event, err))
      .catch(() => {})
      .then(() => res.status(500).send('Handler error'));
  }
  return stripeEvents.markStripeEventProcessed(event && event.id)
    .catch((markErr) => {
      console.error('Webhook handler error:', ...webhookErrorFields(markErr));
      if (isTransientWebhookError(markErr)) {
        res.status(500).send('Handler error');
        return true;
      }
      return false;
    })
    .then((sent) => {
      if (sent === true || res.headersSent) return;
      res.json({ received: true });
    });
}

// Resend Receiving: forward support@ once. Signature is checked on the raw body.
app.post('/api/resend-inbound', async (req, res) => {
  try {
    const result = await resendInbound.handleResendInbound(req);
    if (res.headersSent) return;
    res.status(result.status).json(result.body);
  } catch (err) {
    console.error('[resend-inbound]', webhookHandlerErrorLabel(err));
    if (!res.headersSent) res.status(500).json({ error: 'unavailable' });
  }
});

// Daily trial reminders. Vercel Cron sends Authorization: Bearer CRON_SECRET.
app.get('/api/cron/trial-reminders', async (req, res) => {
  const { cronAuthStatus } = require('./lib/cron-auth');
  const auth = cronAuthStatus(req.headers.authorization);
  if (auth === 503) return res.status(503).json({ error: 'Cron is not configured' });
  if (auth !== 200) return res.status(401).json({ error: 'Unauthorised' });
  if (!stripe) return res.status(503).json({ error: 'Stripe is not configured' });
  let trial;
  try {
    const { runTrialReminders } = require('./lib/trial-reminders');
    trial = await runTrialReminders(stripe);
  } catch (err) {
    console.error('[trial-reminders] failed', ...webhookErrorFields(err));
    return res.status(500).json({ error: 'unavailable' });
  }
  let retention;
  try {
    retention = await require('./lib/retention-nudges').runRetentionNudges();
  } catch (err) {
    console.error('[retention-nudges] failed', webhookHandlerErrorLabel(err));
    retention = { error: 'unavailable' };
  }
  let onboarding;
  try {
    onboarding = await require('./lib/onboarding-emails').runOnboardingEmails();
  } catch (err) {
    console.error('[onboarding-emails] failed', webhookHandlerErrorLabel(err));
    onboarding = { error: 'unavailable' };
  }
  return res.json({ ...trial, retention, onboarding });
});

// Weekly coach brief. Dry run only: builds and records, never sends.
app.get('/api/cron/coach-briefs', async (req, res) => {
  const { cronAuthStatus } = require('./lib/cron-auth');
  const auth = cronAuthStatus(req.headers.authorization);
  if (auth === 503) return res.status(503).json({ error: 'Cron is not configured' });
  if (auth !== 200) return res.status(401).json({ error: 'Unauthorised' });
  try {
    const summary = await require('./lib/coach-weekly-brief').runCoachWeeklyBriefs();
    return res.json({ ...summary, dryRun: true, sent: 0 });
  } catch (err) {
    console.error('[coach-briefs] failed', webhookHandlerErrorLabel(err));
    return res.status(500).json({ error: 'unavailable' });
  }
});

// Add API router before auth middleware
const apiRouter = require('./api_server');
app.use('/api', apiRouter);

// Receipt scanner (multer file upload — must mount separately)
const receiptScanner = require('./receipt-scanner');
app.use('/api/receipt', receiptScanner);

// Receipt price memory and pantry (signed-in, store neutral)
const priceMemory = require('./lib/price-memory');
app.use('/api/pantry', priceMemory.pantryRouter);
app.use('/api/price-memory', priceMemory.priceRouter);
app.use('/api', priceMemory.spendRouter);

// Coach weekly brief: brief-only opt-out setter (dry run only, never touches global unsubscribe).
// Order-dependent: mounted before coachApi.api (/api/coach). If that gains a catch-all or auth middleware, re-check.
app.use('/api/coach', require('./lib/coach-brief-prefs').createCoachBriefPrefsRouter({
  // Same bearer check, then the strict session rules (HS256, userId, no purpose claim).
  requireAuthUser: (req) => {
    requireAuthUser(req); // throws when the Authorization header is missing, so the slice below is safe
    return require('./lib/session-token').verifySessionToken(req.headers['authorization'].slice(7), jwtSecret());
  },
  getPool: () => require('./server/storage.js').getPool(),
}));

// Commitment programs, manual session log and Training streak. Free for every signed-in user.
app.use('/api/commitments', require('./lib/commitments-routes').createCommitmentsRouter({
  getPool: () => require('./server/storage.js').getPool(),
  getJwtSecret: () => jwtSecret(),
  ensureSchema: () => require('./lib/db-migrate').ensureSchema(),
}));

// AI Meal Planner
const mealPlanner = require('./meal-planner');
app.use('/api/meal-plan', mealPlanner);

// Shopper API retired: every endpoint answers 410 Gone.
const shopperApi = require('./shopper');
app.use('/api/shopper', shopperApi);

// Coach plan builder (PT). Billing and landers stay in other parts.
const coachApi = require('./coach-api');
app.use('/api/coach', coachApi.api);
app.use(coachApi.pages);

// Food Database (search + macro lookup)
const foodDb = require('./food-db');
app.use('/api/foods', foodDb);

// Health check — used by Railway to verify the app is running
// Clean URLs for SEO landing pages
app.get('/for-pts', (req, res) => res.sendFile('for-pts.html', { root: 'public' }));
// Bolt-On 2 PR B: progress-card coach referral share page.
app.use(require('./lib/coach-referral-share').router);
app.get('/for-trainers', (req, res) => res.redirect(301, '/for-pts'));
app.get(['/best-pt-software-australia', '/best-pt-software-australia.html'], (req, res) => res.redirect(301, '/for-pts'));
app.get('/best-personal-trainer-software-australia', (req, res) => res.redirect(301, '/for-pts'));
app.get('/receipt-nutrition-scanner', (req, res) => res.sendFile('receipt-nutrition-scanner.html', { root: 'public' }));
app.get('/receipt-to-meal-plan', (req, res) => res.redirect(301, '/receipt-nutrition-scanner'));
app.get('/ai-meal-planner-australia', (req, res) => res.sendFile('ai-meal-planner-australia.html', { root: 'public' }));
app.get('/high-protein-staples-meal-plan', (req, res) => res.sendFile('high-protein-staples-meal-plan.html', { root: 'public' }));
app.get('/haul-teardown', (req, res) => res.sendFile('haul-teardown.html', { root: 'public' }));
app.get('/woolworths-haul-teardown', (req, res) => res.redirect(301, '/haul-teardown'));
// Shopper retired: page and old aliases 301 to the in-app shopping list.
for (const route of ['/shopper', '/shopper.html', '/fitness-butler', '/butler']) {
  app.get(route, (req, res) => res.redirect(301, '/app.html#shopping'));
}
// /demo retired: the sample receipt is gone. Send people to their own scan.
app.get(['/demo', '/demo.html', '/try'], (req, res) => res.redirect(301, '/#first-scan'));
// SEO pack 2 landers (new routes only)
// Store names are out of marketing slugs (Wilson, PR 76). Old URLs 301 here and in vercel.json.
app.get('/supermarket-meal-planner', (req, res) => res.sendFile('supermarket-meal-planner.html', { root: 'public' }));
app.get('/grocery-meal-planner', (req, res) => res.sendFile('grocery-meal-planner.html', { root: 'public' }));
for (const [from, to] of [
  ['/woolworths-meal-planner', '/supermarket-meal-planner'],
  ['/coles-meal-planner', '/grocery-meal-planner'],
  ['/pt-client-meal-plans-woolworths', '/pt-client-meal-plans'],
  // FitMunch doesn't plan to a price (Wilson, PR 121): both budget landers became the staples page.
  ['/budget-meal-plan', '/high-protein-staples-meal-plan'],
  ['/budget-meal-planner', '/high-protein-staples-meal-plan'],
]) {
  app.get([from, `${from}.html`], (req, res) => res.redirect(301, to + (req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '')));
}
app.get('/meal-prep-shopping-list', (req, res) => res.sendFile('meal-prep-shopping-list.html', { root: 'public' }));
app.get('/high-protein-shopping-list', (req, res) => res.sendFile('high-protein-shopping-list.html', { root: 'public' }));
app.get('/ai-meal-plan-shopping-list', (req, res) => res.sendFile('ai-meal-plan-shopping-list.html', { root: 'public' }));
// FitMunch Coach landers. Trial CTA is /for-pts#coach until Coach checkout exists.
app.get('/meal-plan-software-personal-trainers', (req, res) => res.sendFile('meal-plan-software-personal-trainers.html', { root: 'public' }));
app.get('/pt-client-meal-plans', (req, res) => res.sendFile('pt-client-meal-plans.html', { root: 'public' }));
app.get('/fitmunch-coach-vs-spreadsheets', (req, res) => res.sendFile('fitmunch-coach-vs-spreadsheets.html', { root: 'public' }));
// SEO pack 3 landers (new routes only; do not retarget pack 1 or pack 2)
app.get('/family-meal-plan', (req, res) => res.sendFile('family-meal-plan.html', { root: 'public' }));
app.get('/macro-meal-planner', (req, res) => res.sendFile('macro-meal-planner.html', { root: 'public' }));
app.get('/macro-counting-grocery-list', (req, res) => res.sendFile('macro-counting-grocery-list.html', { root: 'public' }));
app.get('/meal-plan-for-one', (req, res) => res.sendFile('meal-plan-for-one.html', { root: 'public' }));
// Answer pages. Slugs and copy live in lib/answer-pages.js.
for (const page of require('./lib/answer-pages').PAGES) {
  app.get(`/${page.slug}`, (req, res) => res.sendFile(`${page.slug}.html`, { root: 'public' }));
}
// /funnel is gated before static files (analytics key required).

// Clean auth/app URLs (marketing + IG often omit .html)
function authQuery(req) {
  return req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
}
function registerRedirectTarget(req) {
  // Preserve inbound query (plan/invite/etc). Do not default plan=premium:
  // "Start free" / /register must open a free account, not Stripe checkout.
  const q = authQuery(req);
  if (!q) return '/login.html#register';
  return `/login.html${q}#register`;
}
app.get('/login', (req, res) => {
  // Helmet's strict-origin-when-cross-origin wins over vercel.json on this 301.
  // Reset links hit /login, so the redirect itself must not send a referrer.
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.redirect(301, '/login.html' + authQuery(req));
});
app.get('/register', (req, res) => res.redirect(301, registerRedirectTarget(req)));
// Common aliases people/typeahead/bookmarks hit - must not 404
app.get('/auth', (req, res) => res.redirect(301, registerRedirectTarget(req)));
app.get('/signup', (req, res) => res.redirect(301, registerRedirectTarget(req)));
app.get('/sign-up', (req, res) => res.redirect(301, registerRedirectTarget(req)));
app.get('/app', (req, res) => res.redirect(302, '/app.html' + authQuery(req)));
app.get('/checkout', (req, res) => res.redirect(302, '/pricing'));
app.get('/help', (req, res) => {
  applyMarketingCache(res);
  const q = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  res.redirect(301, '/support' + q);
});
app.get('/support', (req, res) => res.sendFile('support.html', { root: 'public' }));
app.get('/refund', (req, res) => res.sendFile('refund.html', { root: 'public' }));
app.get('/terms', (req, res) => res.sendFile('terms.html', { root: 'public' }));
app.get('/pricing', (req, res) => res.sendFile('pricing.html', { root: 'public' }));
app.get('/coach/upgrade', (req, res) => res.sendFile('coach-upgrade.html', { root: 'public' }));
app.get('/contact', (req, res) => res.sendFile('contact.html', { root: 'public' }));
app.get('/privacy', (req, res) => res.sendFile('privacy.html', { root: 'public' }));
app.get('/checkout/success', (req, res) => {
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Cache-Control', 'no-store');
  res.sendFile('success.html', { root: 'public' });
});


const { ok: apiOk } = require('./lib/api-json');

// Debug DB probe — disabled in production (was publicly exposing schema names).
app.get("/api/db-test", (req, res) => {
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL) {
    return res.status(404).json({ success: false, error: 'Not found' });
  }
  return (async () => {
    try {
      const pg = require("pg");
      const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: require('./lib/pg-ssl').pgSsl(), connectionTimeoutMillis: 5000 });
      await pool.query("SELECT 1 as connected");
      const tables = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'");
      await pool.end();
      res.json({ ok: true, tables: tables.rows.map(r => r.table_name) });
    } catch (e) {
      console.error('[db-test]', e);
      res.status(500).json({ ok: false, error: GENERIC_API_ERROR });
    }
  })();
});
app.get('/api/health', (req, res) => {
  // Deployed builds without a usable GUEST_CLAIM_SECRET fail the health check
  // loudly. The reason is generic; the value is never read out.
  if (require('./lib/guest-claim').guestClaimSecretProblem()) {
    console.error('[health] CONFIG ERROR: guest claim secret');
    return res.status(503).json({ status: 'misconfigured', service: 'fitmunch' });
  }
  apiOk(res, {
    status: 'ok',
    timestamp: new Date().toISOString(),
    service: 'fitmunch',
  });
});

// Old public Stripe probe. Do not publish payment-test internals.
app.get('/api/stripe-test', (_req, res) => {
  return res.status(404).json({ success: false, error: 'Not found' });
});

// Endpoint to create a Stripe checkout session
// Fixed-window limiter shared across serverless instances via Postgres
// (lib/shared-counters, atomic upsert). Fails closed: if the shared counter
// cannot be reached, the request is refused before any Stripe call.
function sharedLimiter({ scope, windowMs, limit, key, message }) {
  return async function sharedLimit(req, res, next) {
    let hits;
    try {
      hits = await hitRateCounter(scope, key(req), { windowMs, failClosed: true });
    } catch (err) {
      console.error(`[rate-limit] ${scope} counter unavailable`, webhookHandlerErrorLabel(err));
      res.set('Cache-Control', 'no-store');
      res.set('Retry-After', '60');
      return res.status(503).json({ success: false, message: 'Service busy. Please try again shortly.' });
    }
    const max = limit();
    res.set('RateLimit-Limit', String(max));
    res.set('RateLimit-Remaining', String(Math.max(0, max - hits)));
    if (hits > max) {
      res.set('Cache-Control', 'no-store');
      res.set('Retry-After', String(Math.ceil(windowMs / 1000)));
      return res.status(429).json({ success: false, message });
    }
    return next();
  };
}
function envLimitEarly(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
// Guest flow (creates a customer and session without auth): per-IP limit.
const checkoutSessionsLimiter = sharedLimiter({
  scope: 'checkout-sessions-ip',
  windowMs: 60 * 60 * 1000,
  limit: () => envLimitEarly('CHECKOUT_SESSIONS_IP_MAX_PER_HOUR', 10),
  key: (req) => rateLimitKey(req),
  message: 'Too many checkout attempts. Please try again later.',
});

app.post('/api/stripe/checkout-sessions', checkoutSessionsLimiter, async (req, res) => {
  if (!stripe) {
    return res.status(503).json({
      success: false,
      message: 'Stripe is not configured'
    });
  }
  
  try {
    const { priceId, customerId, successUrl, cancelUrl } = req.body || {};

    if (!priceId || !customerId || !successUrl || !cancelUrl) {
      return res.status(400).json({ 
        success: false, 
        message: 'Missing required parameters'
      });
    }

    const plan = planForPriceId(priceId);
    // Retired plans (pt-starter, pt-pro) still map for existing subscribers
    // but are not sold: only plans priceIdForPlan allows, or Coach.
    const isCoach = plan === 'coach-39' || plan === 'coach-79';
    const sellable = plan && (isCoach || priceIdForPlan(plan) === priceId);
    if (!sellable) {
      return res.status(400).json({ success: false, message: 'Unknown FitMunch price.' });
    }
    // Coach prices are never sold here. This endpoint is unauthenticated and
    // cannot link a subscription to a trainer account, so a trainer would pay
    // and get no Coach access. Trainers use /api/coach/checkout.
    if (isCoach) {
      return res.status(400).json({ success: false, message: 'Unknown FitMunch price.' });
    }

    // Unauthenticated. Ignore the customer id in the body: attaching Checkout
    // to it would show that customer's saved cards and leak subscription state.
    const storage = require('./server/storage.js');
    const { nonce, ip, userAgent } = checkoutRequestParts(req, req.body || {});
    const email = String(req.body?.email || '').trim().toLowerCase();
    const fingerprint = guestCheckoutFingerprint({
      nonce,
      email,
      plan,
      ip,
      userAgent,
      uniquePerRequest: !nonce && !email,
    });
    const result = await storage.withStripeCustomerLock(`guest:${fingerprint}:${email}:${priceId}`, () =>
      openUnauthenticatedCheckout(stripe, {
        fingerprint,
        email,
        priceId,
        plan,
        origin: checkoutOrigin(req),
      })
    );

    sendStripeJson(res, {
      success: true,
      url: result.url,
      id: result.id
    });
  } catch (error) {
    console.error('Error creating checkout session:', webhookHandlerErrorLabel(error));
    res.status(500).json({
      success: false,
      message: 'Failed to create checkout session',
    });
  }
});

const {
  PRICE_IDS,
  priceIdForPlan,
  PRICE_TO_TIER,
  tierForPriceId,
  premiumAnnualAvailable,
  jwtSecret,
  checkoutOrigin,
  normalizeCheckoutPlan,
  subscriptionTierUpdateFromStripe,
  findOrCreateStripeCustomer,
  resolveSubscriptionCheckout,
  cancelNewerDuplicateSubscriptions,
  customerStillHasLiveFitMunchSub,
  stripeIdempotencyKey,
  planForPriceId,
  guestCheckoutFingerprint,
  checkoutRequestParts,
  openUnauthenticatedCheckout,
  createFitMunchCustomer,
  checkoutSessionIsFitMunch,
  subscriptionMatchesAllowlist,
  isFitMunchSubscription,
  cancelNewerDuplicatesAcrossCustomers,
  linkedCustomerHasLiveFitMunchSub,
  LIVE_SUBSCRIPTION_STATUSES,
  resetCheckoutGuardsForTests,
} = require('./lib/fitmunch-checkout');

function requireAuthUser(req) {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    const err = new Error('Authentication required.');
    err.statusCode = 401;
    throw err;
  }
  const jwtLib = require('jsonwebtoken');
  try {
    return jwtLib.verify(authHeader.slice(7), jwtSecret(), { algorithms: ['HS256'] });
  } catch (err) {
    if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
      const authErr = new Error('Authentication required.');
      authErr.statusCode = 401;
      throw authErr;
    }
    throw err;
  }
}

function sendAuthError(err, res) {
  if (err.statusCode === 401 || err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
    res.status(401).json({ error: 'Authentication required.' });
    return true;
  }
  return false;
}

async function loadCheckoutUser(decoded) {
  const storage = require('./server/storage.js');
  let checkoutSmokeFallback = false;
  let user = null;
  try {
    user = await storage.getUserById(decoded.userId);
  } catch (dbErr) {
    if (process.env.FITMUNCH_CHECKOUT_SMOKE_FALLBACK === 'true' && process.env.NODE_ENV !== 'production') {
      checkoutSmokeFallback = true;
      user = {
        id: decoded.userId,
        email: decoded.email || `smoke-${decoded.userId}@fitmunch.invalid`,
        name: decoded.name || 'FitMunch Smoke User',
        subscriptionTier: 'free',
        stripeCustomerId: null,
      };
    } else {
      throw dbErr;
    }
  }
  if (!user) {
    const err = new Error('User not found.');
    err.statusCode = 404;
    throw err;
  }
  return { storage, user, checkoutSmokeFallback };
}

function checkoutJson(result) {
  if (result.alreadySubscribed) {
    return {
      alreadySubscribed: true,
      url: null,
      message: result.message,
    };
  }
  return { url: result.url, id: result.id };
}

function quickCheckoutCancelPath(plan) {
  if (plan === 'premium-annual') return '/login.html?plan=premium&billing=annual&cancelled=1#register';
  if (plan === 'premium') return '/login.html?plan=premium&cancelled=1#register';
  return '/pricing?cancelled=1';
}

// Public pricing switches. Annual shows only when its Stripe price is set.
app.get('/api/pricing/config', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    success: true,
    premiumAnnual: premiumAnnualAvailable(),
    freeAiMonthly: require('./lib/ai-usage').freeMonthlyLimit(),
    premiumMonthly: PREMIUM_MONTHLY_LABEL,
    premiumAmount: PREMIUM_AMOUNT_LABEL,
    premiumAnnualLabel: PREMIUM_ANNUAL_LABEL,
    premiumMonthlyAmount: PREMIUM_MONTHLY_AMOUNT,
    premiumCurrency: PREMIUM_CURRENCY,
    coach39Amount: COACH_39_AMOUNT_LABEL,
    coach39Monthly: COACH_39_MONTHLY_LABEL,
    coach79Amount: COACH_79_AMOUNT_LABEL,
    coach79Monthly: COACH_79_MONTHLY_LABEL,
  });
});

// Signed-out checkout (Wilson's ruling, PR 78 r2): go straight to Stripe.
//   live subscriber (active, trialing, past_due, unpaid) -> sign-in email, no Checkout
//   returning trial user -> Checkout with no trial, and the page says so first
//   new -> Checkout with the 14-day trial
// Per-IP and per-normalised-email limits stop bulk email lookups.
const QUICK_CHECKOUT_SIGNIN_REPLY = Object.freeze({
  success: true,
  signIn: true,
  message: 'You already have FitMunch Premium on this email. We sent you a sign-in link.',
});
function envLimit(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
const quickCheckoutEmailMax = () => envLimit('QUICK_CHECKOUT_EMAIL_MAX_PER_HOUR', 5);
const QUICK_CHECKOUT_LIMITED = 'Too many checkout attempts. Please try again later.';
const quickCheckoutLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: () => envLimit('QUICK_CHECKOUT_IP_MAX_PER_HOUR', 10),
  keyGenerator: rateLimitKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: QUICK_CHECKOUT_LIMITED },
});
app.use('/api/quick-checkout', quickCheckoutLimiter);

const supportFormLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  keyGenerator: rateLimitKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many messages. Try again later.' },
});
app.post('/api/support', supportFormLimiter, async (req, res) => {
  try {
    const { sendSupportConfirmation } = require('./lib/support-confirm');
    const result = await sendSupportConfirmation(req.body || {});
    res.status(result.status).json(result.body);
  } catch (err) {
    sendApiError(res, err, 'Support form error');
  }
});

/** Sends work past the response on Vercel (waitUntil); off Vercel it just runs. */
function runInBackground(promise) {
  const safe = Promise.resolve(promise).catch((err) => {
    console.error('[quick-checkout] background send failed', ...webhookErrorFields(err));
  });
  try {
    const { waitUntil } = require('@vercel/functions');
    waitUntil(safe);
  } catch (_) {
    /* not on Vercel */
  }
  return safe;
}

async function quickCheckoutEmailLimited(canonical) {
  try {
    const { hitRateCounter } = require('./lib/shared-counters');
    const hits = await hitRateCounter('quick-checkout-email', canonical, { windowMs: 60 * 60 * 1000 });
    return hits > quickCheckoutEmailMax();
  } catch (_) {
    return false;
  }
}

// Signed-out first week. No account, no AI, no saved sample day.
const { previewWeek } = require('./lib/first-run-plan');
const { guardPreview } = require('./server/target-guard');
const { previewBody } = require('./server/body-units');
const safetyGate = require('./server/safety-gate');
const firstRunLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  keyGenerator: rateLimitKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many previews. Please try again later.' },
});
app.post('/api/first-run/preview', firstRunLimiter, (req, res) => {
  try {
    if (safetyGate.stopped('/api/first-run/preview', req, res)) return undefined;
    const body = req.body || {};
    const measured = previewBody(body);
    if (measured.error) return res.status(400).json({ success: false, error: measured.error });
    const out = guardPreview(previewWeek, {
      goal: body.goal,
      ...measured.input,
      training: body.training,
    }, measured.heightCm);
    res.set('Cache-Control', 'no-store');
    res.json(out);
  } catch (err) {
    const status = Number(err && err.status) || 500;
    if (status >= 500) {
      console.error('[first-run] preview failed');
      return res.status(500).json({ success: false, error: 'Could not build your day. Try again.' });
    }
    res.status(status).json({ success: false, error: err.message || 'Check those numbers and try again.' });
  }
});

// Free macro grocery-list tool. No account, no AI, no Stripe. Own limiter, same 429 copy style.
const { previewGroceryWeek } = require('./lib/first-run-plan');
const { neutralise: groceryNeutral } = require('./lib/store-neutral');
const groceryToolLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  keyGenerator: rateLimitKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many lists. Please try again later.' },
});
app.post('/api/grocery-tool/generate', groceryToolLimiter, (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    if (safetyGate.stopped('/api/grocery-tool/generate', req, res)) return undefined;
    const body = req.body || {};
    const measured = previewBody(body);
    if (measured.error) return res.status(400).json({ success: false, error: measured.error });
    const out = guardPreview(previewGroceryWeek, {
      goal: body.goal,
      ...measured.input,
      training: body.training,
      allergies: body.allergies,
      excludeOwned: body.excludeOwned,
    }, measured.heightCm);
    res.json(groceryNeutral(out));
  } catch (err) {
    const status = Number(err && err.status) || 500;
    if (status >= 500) {
      console.error('[grocery-tool] generate failed');
      return res.status(500).json({ success: false, error: 'Could not build your list. Try again.' });
    }
    res.status(status).json({ success: false, error: err.message || 'Check those numbers and try again.' });
  }
});

// ── PUBLIC CHECKOUT (no auth, creates customer on the fly, 14-day trial) ──────
app.post('/api/quick-checkout', async (req, res) => {
  if (!stripe) return res.status(503).json({ success: false, error: 'Stripe not configured.' });

  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const plan = req.body?.plan;
    if (!email || !plan) {
      return res.status(400).json({ success: false, error: 'Email and plan are required.' });
    }
    if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return res.status(400).json({ success: false, error: 'Enter a valid email.' });
    }

    // Validate before any Stripe call.
    const priceId = priceIdForPlan(plan);
    if (!priceId) {
      return res.status(400).json({ success: false, error: 'Unknown plan. Use premium or premium-annual.' });
    }

    const { canonicalTrialEmail, trialHistoryForEmail } = require('./lib/trial-guard');
    const canonical = canonicalTrialEmail(email);
    res.set('Cache-Control', 'no-store');
    if (await quickCheckoutEmailLimited(canonical)) {
      return res.status(429).json({ success: false, error: QUICK_CHECKOUT_LIMITED });
    }

    const history = await trialHistoryForEmail(stripe, email);
    if (history.live) {
      // Never a second subscription. The sign-in link goes to the inbox.
      const emailApi = require('./server/email.js');
      runInBackground(emailApi.sendSignInToManageEmail(email));
      return res.json(QUICK_CHECKOUT_SIGNIN_REPLY);
    }

    // A Checkout created here is never reused for another email, and no
    // existing customer is attached to it (PR 21/23).
    const storage = require('./server/storage.js');
    const { nonce, ip, userAgent } = checkoutRequestParts(req, req.body || {});
    const fingerprint = guestCheckoutFingerprint({ nonce, email, plan, ip, userAgent });
    const trial = !history.trialUsed;
    const result = await storage.withStripeCustomerLock(`guest:${fingerprint}`, () =>
      openUnauthenticatedCheckout(stripe, {
        fingerprint,
        email,
        priceId,
        plan,
        trial,
        canonicalEmail: canonical,
        origin: checkoutOrigin(req),
        successPath: '/success.html?session_id={CHECKOUT_SESSION_ID}',
        cancelPath: quickCheckoutCancelPath(plan),
        sourcePage: req.body?.sourcePage,
        utm: req.body?.utm,
      })
    );
    const { TRIAL_USED_COPY } = require('./server/email.js');
    return sendStripeJson(res, {
      success: true,
      url: result.url,
      id: result.id,
      trial,
      ...(trial ? {} : { notice: TRIAL_USED_COPY[plan] || TRIAL_USED_COPY.premium }),
    });
  } catch (error) {
    return sendApiError(res, error, 'Quick checkout error');
  }
});

app.post('/api/checkout', async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Stripe not configured.' });

  try {
    const decoded = requireAuthUser(req);

    const requestedPlan = typeof req.body?.plan === 'string' ? req.body.plan : null;
    if (!requestedPlan) {
      return res.status(400).json({ error: 'Plan is required.' });
    }
    const plan = normalizeCheckoutPlan(requestedPlan, decoded.role);
    // Validate before any Stripe call.
    const priceId = priceIdForPlan(plan);
    if (!priceId) {
      return res.status(400).json({ error: 'Unknown plan.' });
    }

    const { storage, user, checkoutSmokeFallback } = await loadCheckoutUser(decoded);
    const { eq } = require('drizzle-orm');
    const result = await storage.withStripeCustomerLock(`user:${user.id}`, async () => {
      // Re-read inside the lock so a concurrent new-user submit sees the customer
      // id the first request just stored.
      let current = user;
      if (!checkoutSmokeFallback) {
        const fresh = await storage.getUserById(user.id);
        if (fresh) current = fresh;
      }
      if (current.stripeCustomerId && await linkedCustomerHasLiveFitMunchSub(stripe, current.stripeCustomerId)) {
        return {
          alreadySubscribed: true,
          url: null,
          message: 'You already have an active FitMunch subscription. Open Billing to manage it.',
        };
      }
      const customerId = await findOrCreateStripeCustomer(stripe, {
        userId: current.id,
        email: current.email,
        name: current.name,
        existingCustomerId: current.stripeCustomerId,
      });
      if (!checkoutSmokeFallback && customerId !== current.stripeCustomerId) {
        await storage.updateUserSubscription(current.id, current.subscriptionTier || 'free', null);
        await storage.db.update(storage.schema.users)
          .set({ stripeCustomerId: customerId })
          .where(eq(storage.schema.users.id, current.id));
      }
      return resolveSubscriptionCheckout(stripe, {
        customerId,
        priceId,
        plan,
        email: current.email,
        origin: checkoutOrigin(req),
        userId: current.id,
        sourcePage: req.body?.sourcePage,
        utm: req.body?.utm,
      });
    });

    sendStripeJson(res, checkoutJson(result));
  } catch (err) {
    if (sendAuthError(err, res)) return;
    if (err.statusCode === 404) return res.status(404).json({ error: 'User not found.' });
    return sendApiError(res, err, 'Checkout error');
  }
});

// FitMunch Coach. Separate from consumer Premium (A$19.99). Price IDs are env-only.
app.post('/api/coach/checkout', async (req, res) => {
  if (!stripe) return res.status(503).json({ success: false, error: 'Stripe not configured.' });
  const coachBilling = require('./lib/fitmunch-coach-billing');
  try {
    const plan = typeof req.body?.plan === 'string' ? req.body.plan.trim() : '';
    if (!coachBilling.isCoachPlan(plan)) {
      return res.status(400).json({
        success: false,
        error: 'Unknown Coach plan. Use coach-39 or coach-79.',
      });
    }
    const priceId = coachBilling.coachPriceId(plan);
    if (!priceId) {
      const envName = plan === 'coach-39' ? 'STRIPE_COACH_39_PRICE_ID' : 'STRIPE_COACH_79_PRICE_ID';
      console.error(`[coach-checkout] price not configured: ${envName}`);
      return res.status(503).json({ success: false, error: 'Coach checkout is unavailable right now.' });
    }
    let priceOk = false;
    try {
      priceOk = await coachBilling.verifyCoachPrice(stripe, plan, priceId);
    } catch (err) {
      console.error('[coach-checkout] price check failed', webhookHandlerErrorLabel(err));
    }
    if (!priceOk) {
      console.error(`[coach-checkout] configured price does not match ${plan}`);
      return res.status(503).json({ success: false, error: 'Coach checkout is unavailable right now.' });
    }

    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      const decoded = requireAuthUser(req);
      const { storage, user, checkoutSmokeFallback } = await loadCheckoutUser(decoded);
      const { eq } = require('drizzle-orm');
      const result = await storage.withStripeCustomerLock(`user:${user.id}`, async () => {
        let current = user;
        if (!checkoutSmokeFallback) {
          const fresh = await storage.getUserById(user.id);
          if (fresh) current = fresh;
        }
        if (current.stripeCustomerId && await linkedCustomerHasLiveFitMunchSub(stripe, current.stripeCustomerId)) {
          return coachBilling.openCoachBilling(stripe, {
            customerId: current.stripeCustomerId,
            priceId,
            plan,
            email: current.email,
            origin: checkoutOrigin(req),
            userId: current.id,
          });
        }
        const customerId = await findOrCreateStripeCustomer(stripe, {
          userId: current.id,
          email: current.email,
          name: current.name,
          existingCustomerId: current.stripeCustomerId,
        });
        if (!checkoutSmokeFallback && customerId !== current.stripeCustomerId) {
          await storage.updateUserSubscription(current.id, current.subscriptionTier || 'free', null);
          await storage.db.update(storage.schema.users)
            .set({ stripeCustomerId: customerId })
            .where(eq(storage.schema.users.id, current.id));
        }
        return coachBilling.openCoachBilling(stripe, {
          customerId,
          priceId,
          plan,
          email: current.email,
          origin: checkoutOrigin(req),
          userId: current.id,
        });
      });
      if (result.upgraded) {
        return res.json({
          success: true,
          upgraded: true,
          url: null,
          id: result.id,
          message: result.message,
        });
      }
      return sendStripeJson(res, { success: true, ...checkoutJson(result) });
    }

    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) {
      return res.status(400).json({ success: false, error: 'Email and plan are required.' });
    }
    const storage = require('./server/storage.js');
    const { nonce, ip, userAgent } = checkoutRequestParts(req, req.body || {});
    const fingerprint = guestCheckoutFingerprint({ nonce, email, plan, ip, userAgent });
    const result = await storage.withStripeCustomerLock(`guest:coach:${fingerprint}`, () =>
      openUnauthenticatedCheckout(stripe, {
        fingerprint,
        email,
        priceId,
        plan,
        origin: checkoutOrigin(req),
        successPath: coachBilling.COACH_SUCCESS_PATH,
        cancelPath: coachBilling.COACH_CANCEL_PATH,
      })
    );
    return sendStripeJson(res, { success: true, url: result.url, id: result.id });
  } catch (err) {
    if (sendAuthError(err, res)) return;
    if (err.statusCode === 404) return res.status(404).json({ success: false, error: 'User not found.' });
    const status = Number(err.statusCode);
    const code = status >= 400 && status < 500 ? status : 500;
    if (code >= 500 || isInternalLeak(err && err.message)) {
      console.error('Coach checkout error:', err);
      return res.status(500).json({ success: false, error: 'Coach checkout failed.' });
    }
    return res.status(code).json({ success: false, error: err.message || 'Coach checkout failed.' });
  }
});

// Logged-in redemption of a guest checkout claim token. Email is not accepted.
app.post('/api/stripe/claim-preview', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const decoded = requireAuthUser(req);
    const { user } = await loadCheckoutUser(decoded);
    const token = req.body && req.body.token;
    if (!token || typeof token !== 'string') {
      return res.status(400).json({ success: false, error: 'Claim link is invalid or expired.' });
    }
    const { previewGuestClaim } = require('./lib/guest-claim');
    const result = await previewGuestClaim(user, token, stripe);
    return res.status(result.status).json({
      success: Boolean(result.ok),
      ...(result.ok ? {
        payerEmailMasked: result.payerEmailMasked,
        accountEmailMasked: result.accountEmailMasked,
      } : { error: result.error }),
    });
  } catch (err) {
    if (sendAuthError(err, res)) return;
    if (err.statusCode === 404) return res.status(404).json({ success: false, error: 'User not found.' });
    console.error('[claim-preview] failed', ...webhookErrorFields(err));
    return res.status(500).json({ success: false, error: 'Could not attach billing. Try again.' });
  }
});

app.post('/api/stripe/claim-guest', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const decoded = requireAuthUser(req);
    const { user } = await loadCheckoutUser(decoded);
    const token = req.body && req.body.token;
    if (!token || typeof token !== 'string') {
      return res.status(400).json({ success: false, error: 'Claim link is invalid or expired.' });
    }
    const { redeemGuestClaim } = require('./lib/guest-claim');
    const result = await redeemGuestClaim(user, token, stripe);
    return res.status(result.status).json({
      success: Boolean(result.ok),
      linked: Boolean(result.ok),
      ...(result.alreadyAttached ? { alreadyAttached: true } : {}),
      ...(result.ok ? {} : { error: result.error }),
    });
  } catch (err) {
    if (sendAuthError(err, res)) return;
    if (err.statusCode === 404) return res.status(404).json({ success: false, error: 'User not found.' });
    console.error('[claim-guest] failed', ...webhookErrorFields(err));
    return res.status(500).json({ success: false, error: 'Could not attach billing. Try again.' });
  }
});

// Public "Email me a new link" for an expired or lost guest claim link.
// Same reply for every input; the link only goes to the Stripe customer email.
//
// Timing: every request replies at one fixed time (CLAIM_RESEND_WINDOW_MS
// after it starts), whether or not an email matches. The rate check and Stripe
// lookup are capped at 60% of the window and the send at 93%, so the work
// always settles before the reply and a match can't be told from a miss by
// response time. A send that hits its cap is logged as CLAIM_RESEND_TIMEOUT.
const CLAIM_RESEND_IP_MAX = 5;
const CLAIM_RESEND_IP_WINDOW_MS = 15 * 60 * 1000;
const CLAIM_RESEND_WINDOW_MS = 3000;
function claimResendWindowMs() {
  const raw = process.env.CLAIM_RESEND_WINDOW_MS;
  const isTest = process.env.NODE_ENV === 'test';
  if (raw != null && raw !== '' && Number.isFinite(Number(raw))) {
    const n = Math.max(0, Number(raw));
    // Production never drops the reply window (CLAIM_RESEND_WINDOW_MS=0 would
    // otherwise remove the fixed-time reply and reopen a timing oracle).
    return isTest ? n : Math.max(500, n);
  }
  return isTest ? 0 : CLAIM_RESEND_WINDOW_MS;
}
// Per-IP limit, shared across instances through Postgres (memory when there
// is no database). See lib/shared-counters.js.
async function claimResendLimiter(req, res, next) {
  let hits = 0;
  try {
    const { hitRateCounter } = require('./lib/shared-counters');
    hits = await hitRateCounter('claim-resend-ip', rateLimitKey(req), { windowMs: CLAIM_RESEND_IP_WINDOW_MS });
  } catch (err) {
    console.error('[claim-resend] rate check failed', ...webhookErrorFields(err));
  }
  if (hits > CLAIM_RESEND_IP_MAX) {
    res.set('Cache-Control', 'no-store');
    res.set('Retry-After', String(Math.ceil(CLAIM_RESEND_IP_WINDOW_MS / 1000)));
    return res.status(429).json({ success: false, error: 'Too many requests. Try again in 15 minutes.' });
  }
  return next();
}
// Test-only observer of the handler's own reply window (see
// test_guest_claim_r5.js). Null in production; never affects the reply.
let claimResendObserver = null;
app.post('/api/stripe/claim-resend', claimResendLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const started = Date.now();
  const startedHr = process.hrtime.bigint();
  const windowMs = claimResendWindowMs();
  const { resendGuestClaimLink, RESEND_GENERIC_REPLY } = require('./lib/guest-claim');
  try {
    const email = req.body && typeof req.body === 'object' ? req.body.email : '';
    await resendGuestClaimLink(email, stripe, windowMs ? {
      lookupDeadlineAt: started + Math.floor(windowMs * 0.6),
      sendDeadlineAt: started + Math.floor(windowMs * 0.93),
    } : {});
  } catch (err) {
    console.error('[claim-resend] failed', ...webhookErrorFields(err));
  }
  const wait = windowMs - (Date.now() - started);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  if (claimResendObserver) {
    try {
      claimResendObserver({ windowMs, replyMs: Number(process.hrtime.bigint() - startedHr) / 1e6 });
    } catch (_) { /* test hook only */ }
  }
  return res.status(200).json({ success: true, message: RESEND_GENERIC_REPLY });
});

// Billing interval of a live Stripe subscription: 'month', 'year' or null.
function billingIntervalOf(live) {
  const liveInterval = live?.items?.data?.[0]?.price?.recurring?.interval;
  return liveInterval === 'month' || liveInterval === 'year' ? liveInterval : null;
}

// ── SUBSCRIPTION SYNC (webhook-independent) ───────────────────────────────────
// Called by the app when returning from Stripe checkout (?subscribed=1) and
// available any time from Billing. Reads the customer's subscriptions straight
// from Stripe and updates the tier — so a missed/misrouted webhook can never
// leave a paying customer stuck on free.
app.post('/api/stripe/sync-subscription', async (req, res) => {
  if (!stripe) return res.status(503).json({ success: false, error: 'Stripe not configured.' });
  try {
    const authHeader = req.headers['authorization'];
    if (!authHeader?.startsWith('Bearer '))
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    const jwtLib = require('jsonwebtoken');
    const decoded = jwtLib.verify(authHeader.slice(7), jwtSecret());

    const { getUserById, updateUserSubscription, updateUserCoachBilling, effectiveTier } = require('./server/storage.js');
    const { isCoachSubscription, coachTierUpdateFromStripe } = require('./lib/fitmunch-coach-billing');
    let user = await getUserById(decoded.userId);
    if (!user) return res.status(404).json({ success: false, error: 'User not found.' });
    if (!user.stripeCustomerId) {
      return res.json({ success: true, tier: effectiveTier(user), synced: false });
    }

    const subs = await stripe.subscriptions.list({ customer: user.stripeCustomerId, status: 'all', limit: 10 });
    const liveRows = (subs.data || []).filter(s => ['active', 'trialing'].includes(s.status));
    const liveCoach = liveRows.find(s => isCoachSubscription(s));
    const live = liveRows.find(s => !isCoachSubscription(s));
    let coach = null;
    if (liveCoach) {
      const coachUpdate = coachTierUpdateFromStripe(liveCoach);
      coach = await updateUserCoachBilling(user.id, coachUpdate, user.settings);
      user.settings = { ...(user.settings || {}), coach };
    }
    let tier = user.subscriptionTier || 'free';
    let expiresAt = null;
    if (live) {
      const priceId = live.items?.data[0]?.price?.id;
      tier = tierForPriceId(priceId) || 'starter';
      const periodEnd = live.current_period_end || live.items?.data[0]?.current_period_end;
      expiresAt = periodEnd ? new Date(periodEnd * 1000) : null;
    } else if (!liveCoach) {
      tier = 'free';
      expiresAt = null;
    }
    const previousTier = user.subscriptionTier || 'free';
    const accessTier = effectiveTier({ ...user, subscriptionTier: tier });
    if (previousTier !== tier) {
      await updateUserSubscription(user.id, tier, expiresAt);
      console.log('[sync-subscription] tier updated');
      if (tier === 'free' && accessTier === 'premium') {
        console.log('[comp] premium comp remains after Stripe sync set the tier to free');
      }
    }
    const trialEndsAt = live && live.status === 'trialing' && live.trial_end
      ? new Date(Number(live.trial_end) * 1000).toISOString()
      : null;
    try {
      const { rememberConsumerBilling } = require('./server/storage.js');
      await rememberConsumerBilling(user.id, {
        status: live && live.status ? live.status : 'free',
        trialEnd: trialEndsAt,
      });
    } catch (err) {
      console.error('[sync-subscription] trial snapshot failed');
    }
    const billingInterval = billingIntervalOf(live);
    return res.json({
      success: true,
      tier: accessTier,
      status: (live || liveCoach)?.status || 'none',
      trialEndsAt,
      billingInterval,
      synced: true,
      ...(coach ? { coach } : {}),
    });
  } catch (err) {
    return sendApiError(res, err, '[sync-subscription]');
  }
});

// Endpoint to create or get Stripe customer
// Authed only. Creates or returns the Stripe customer for the logged-in user's
// own account. Client-supplied email, name and metadata are ignored.
function stripeCustomersUserKey(req) {
  try {
    const decoded = requireAuthUser(req);
    return `u:${String(decoded.userId)}`;
  } catch (_) {
    return `ip:${rateLimitKey(req)}`;
  }
}
const STRIPE_CUSTOMERS_LIMITED = 'Too many requests. Please try again later.';
const stripeCustomersIpLimiter = sharedLimiter({
  scope: 'stripe-customers-ip',
  windowMs: 60 * 60 * 1000,
  limit: () => envLimit('STRIPE_CUSTOMERS_IP_MAX_PER_HOUR', 20),
  key: (req) => rateLimitKey(req),
  message: STRIPE_CUSTOMERS_LIMITED,
});
const stripeCustomersUserLimiter = sharedLimiter({
  scope: 'stripe-customers-user',
  windowMs: 60 * 60 * 1000,
  limit: () => envLimit('STRIPE_CUSTOMERS_USER_MAX_PER_HOUR', 5),
  key: stripeCustomersUserKey,
  message: STRIPE_CUSTOMERS_LIMITED,
});

app.post('/api/stripe/customers', stripeCustomersIpLimiter, stripeCustomersUserLimiter, async (req, res) => {
  let decoded;
  try {
    decoded = requireAuthUser(req);
  } catch (e) {
    if (e.statusCode === 401 || e.name === 'JsonWebTokenError' || e.name === 'TokenExpiredError') {
      return res.status(401).json({ success: false, message: 'Authentication required.' });
    }
    return sendApiError(res, e, 'Stripe customer error');
  }
  if (!decoded || decoded.userId == null || decoded.userId === '') {
    return res.status(401).json({ success: false, message: 'Authentication required.' });
  }
  if (!stripe) {
    return res.status(503).json({ success: false, message: 'Stripe is not configured' });
  }
  try {
    const { storage, user, checkoutSmokeFallback } = await loadCheckoutUser(decoded);
    const { eq } = require('drizzle-orm');
    const customerId = await storage.withStripeCustomerLock(`user:${user.id}`, async () => {
      let current = user;
      if (!checkoutSmokeFallback) {
        const fresh = await storage.getUserById(user.id);
        if (fresh) current = fresh;
      }
      const id = await findOrCreateStripeCustomer(stripe, {
        userId: current.id,
        email: current.email,
        name: current.name,
        existingCustomerId: current.stripeCustomerId,
      });
      if (!checkoutSmokeFallback && id !== current.stripeCustomerId) {
        await storage.db.update(storage.schema.users)
          .set({ stripeCustomerId: id })
          .where(eq(storage.schema.users.id, current.id));
      }
      return id;
    });
    res.json({ success: true, id: customerId, email: String(user.email || '').trim().toLowerCase() });
  } catch (error) {
    if (error.statusCode === 404) return res.status(404).json({ success: false, message: 'User not found.' });
    console.error('Error creating customer:', webhookHandlerErrorLabel(error));
    res.status(500).json({ success: false, message: 'Failed to create customer' });
  }
});

async function subscriptionForSuccessPage(session) {
  if (!session) return null;
  const embedded = session.subscription && typeof session.subscription === 'object' ? session.subscription : null;
  const subId = typeof session.subscription === 'string' ? session.subscription : (embedded && embedded.id) || '';
  if (subId && typeof stripe?.subscriptions?.retrieve === 'function') {
    try {
      const live = await stripe.subscriptions.retrieve(subId);
      if (live) return live;
    } catch (_) {
      return null;
    }
  }
  if (embedded && embedded.status) return embedded;
  const customerId = typeof session.customer === 'string' ? session.customer : session.customer?.id;
  if (!customerId || typeof stripe?.subscriptions?.list !== 'function') return null;
  try {
    const listed = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 });
    const live = (listed?.data || []).filter((sub) =>
      sub && (sub.status === 'trialing' || sub.status === 'active') && subscriptionMatchesAllowlist(sub)
    );
    live.sort((a, b) => (b.created || 0) - (a.created || 0) || String(b.id || '').localeCompare(String(a.id || '')));
    return live[0] || null;
  } catch (_) {
    return null;
  }
}

function trialEndIso(sub) {
  if (!sub || sub.status !== 'trialing' || !sub.trial_end) return '';
  if (!subscriptionMatchesAllowlist(sub)) return '';
  const date = new Date(Number(sub.trial_end) * 1000);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString();
}

function sessionIsCardSetup(session) {
  return session?.mode === 'setup' || session?.metadata?.fm_card_setup === '1';
}

function safeStripeCheckoutUrl(url) {
  return typeof url === 'string' && url.startsWith('https://checkout.stripe.com/') ? url : '';
}

// The reused-card Checkout is a separate open session. The success page for
// the finished card setup needs its URL. Nothing here is charged.
async function openNoTrialCheckoutUrl(stripe, session) {
  const customerId = typeof session?.customer === 'string' ? session.customer : session?.customer?.id;
  if (!customerId || typeof stripe?.checkout?.sessions?.list !== 'function') return '';
  try {
    const open = await stripe.checkout.sessions.list({ customer: customerId, status: 'open', limit: 20 });
    const priceId = session?.metadata?.priceId || '';
    const planId = session?.metadata?.plan || '';
    const hit = (open?.data || []).find((cs) => {
      const meta = cs?.metadata || {};
      return meta.trial === '0' && (meta.priceId === priceId || meta.plan === planId);
    });
    return safeStripeCheckoutUrl(hit && hit.url);
  } catch (_) {
    return '';
  }
}

// ── SESSION LOOKUP (used by success page) ─────────────────────────────────────
// Unauthenticated: anyone holding a session id can call this, so it must never
// return a claim token, personal data (email), or the Stripe customer id, and
// no response from it may be cached. The success page only needs the plan.
app.get('/api/checkout/session', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!stripe) return res.status(503).json({ error: 'Stripe not configured.' });
  const sessionId = req.query.session_id;
  if (!sessionId) return res.status(400).json({ error: 'session_id required' });
  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    // Same brand filter as the webhook: other products on the shared Stripe
    // account are not ours to describe.
    if (!session || !checkoutSessionIsFitMunch(session)) {
      return res.status(404).json({ error: 'Session not found.' });
    }
    const { sessionLoggedInUserId } = require('./lib/guest-claim');
    const guestCheckout = Boolean(
      session.status === 'complete' &&
      !sessionLoggedInUserId(session)
    );
    const sub = await subscriptionForSuccessPage(session);
    const trialEndsAt = trialEndIso(sub);
    const noTrialSub = Boolean(sub && sub.status === 'active' && !sub.trial_end);
    const cardSetup = sessionIsCardSetup(session);
    // A finished card setup with no trialing subscription is not a trial.
    // The page must not say the trial has started. The no-trial Checkout,
    // when one is still open, is the link the customer finishes to pay.
    const setupWithoutTrial = cardSetup && !trialEndsAt;
    let noTrialCheckoutUrl = '';
    if (setupWithoutTrial && !noTrialSub) {
      noTrialCheckoutUrl = await openNoTrialCheckoutUrl(stripe, session);
    }
    const body = {
      plan: session.metadata?.plan || null,
      planLabel: session.metadata?.plan || null,
      paymentStatus: session.payment_status,
      guestCheckout,
      trial: trialEndsAt ? true : (noTrialSub || session.metadata?.trial === '0' || setupWithoutTrial ? false : session.metadata?.trial !== '0'),
    };
    if (cardSetup) body.cardSetup = true;
    if (trialEndsAt) body.trialEndsAt = trialEndsAt;
    if (noTrialCheckoutUrl) body.noTrialCheckoutUrl = noTrialCheckoutUrl;
    res.json(body);
  } catch (e) {
    res.status(404).json({ error: 'Session not found.' });
  }
});

// ── STRIPE CUSTOMER PORTAL (billing / cancel) ─────────────────────────────────
app.post('/api/billing-portal', async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Stripe not configured.' });
  try {
    const decoded = requireAuthUser(req);
    const { user } = await loadCheckoutUser(decoded);
    // Never trust a customer id from the browser. A logged-in user can only
    // open the portal for the Stripe customer stored on their own account.
    const customerId = user.stripeCustomerId;
    if (!customerId) return res.status(400).json({ error: 'No billing account for this user.' });

    const origin = checkoutOrigin(req);
    // In-app opens return to Billing in the app; other callers keep /pricing.
    const inApp = req.body && req.body.returnTo === 'app';
    const returnPath = inApp ? '/app.html#billing' : '/pricing';
    // Cancel opens the portal on the cancel step only when exactly one live FitMunch
    // subscription is found (active, trialing or past_due, passing isFitMunchSubscription).
    // Coach subs are told apart by isCoachSubscription (coach price id or metadata plan).
    // A single live consumer sub is targeted; when more than one FitMunch sub is live
    // (consumer plus Coach), or none, or the lookup fails, the portal home opens. A stored
    // coach subscription id is never used unless it was confirmed live here.
    const cancelIntent = !!(req.body && req.body.cancelIntent === true);
    let cancelSubId = null;
    if (cancelIntent) {
      try {
        const subs = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 10 });
        const liveFitMunch = ((subs && subs.data) || []).filter((s) =>
          s && ['active', 'trialing', 'past_due'].includes(s.status) && isFitMunchSubscription(s));
        if (liveFitMunch.length === 1 && typeof liveFitMunch[0].id === 'string' && liveFitMunch[0].id) {
          cancelSubId = liveFitMunch[0].id;
        }
      } catch (_) {
        cancelSubId = null;
      }
    }
    const portalParams = {
      customer: customerId,
      return_url: `${origin}${returnPath}`,
    };
    if (cancelSubId) {
      portalParams.flow_data = { type: 'subscription_cancel', subscription_cancel: { subscription: cancelSubId } };
    }
    const idemParts = ['portal', user.id, customerId, inApp ? 'app' : 'web'];
    if (cancelSubId) idemParts.push('cancel', cancelSubId);
    let portal;
    try {
      portal = await stripe.billingPortal.sessions.create(portalParams, { idempotencyKey: stripeIdempotencyKey(idemParts) });
    } catch (flowErr) {
      if (!cancelSubId) throw flowErr;
      // Stripe refused the cancel flow (for example a subscription that cannot be cancelled there).
      portal = await stripe.billingPortal.sessions.create(
        { customer: customerId, return_url: `${origin}${returnPath}` },
        { idempotencyKey: stripeIdempotencyKey(['portal', user.id, customerId, inApp ? 'app' : 'web']) }
      );
    }
    // Cancel subscription links set cancelIntent. Card updates do not.
    // Stripe session params stay the same either way. The portal URL is
    // returned without waiting for the win-back write.
    if (req.body && req.body.cancelIntent === true) {
      const intentUser = user;
      Promise.resolve()
        .then(() => require('./lib/retention-nudges').recordCancelIntent(intentUser, { source: 'billing-portal' }))
        .catch((err) => {
          console.error('[retention-nudges] cancel intent failed', webhookHandlerErrorLabel(err));
        });
    }
    sendStripeJson(res, { success: true, url: portal.url });
  } catch (e) {
    if (sendAuthError(e, res)) return;
    if (e.statusCode === 404) return res.status(404).json({ error: 'User not found.' });
    return sendApiError(res, e, 'Billing portal error');
  }
});

// Signed-in landing on the cancel path (login ?intent=cancel, then the app).
// Records one dry-run win-back. Does not open Stripe or change the portal.
app.post('/api/retention/cancel-intent', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const decoded = requireAuthUser(req);
    const { user } = await loadCheckoutUser(decoded);
    const result = await require('./lib/retention-nudges').recordCancelIntent(user, { source: 'cancel-path' });
    return res.json({
      success: true,
      dryRun: true,
      queued: result.queued,
      sent: 0,
    });
  } catch (e) {
    if (sendAuthError(e, res)) return;
    if (e.statusCode === 404) return res.status(404).json({ error: 'User not found.' });
    return sendApiError(res, e, 'Cancel intent error');
  }
});

// GET only shows the confirm page. POST is the RFC 8058 one-click write.
// The token is signed with JWT_SECRET. An unset secret rejects every token.
function retentionUnsubscribeToken(req) {
  const fromQuery = req.query && req.query.token;
  return typeof fromQuery === 'string' ? fromQuery : '';
}

app.get('/api/retention/unsubscribe', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const retention = require('./lib/retention-nudges');
  const token = retentionUnsubscribeToken(req);
  const userId = retention.userIdFromUnsubscribeToken(token);
  if (!userId) {
    return res.status(400).type('html').send(retention.unsubscribePage('This unsubscribe link is not valid.'));
  }
  return res.type('html').send(retention.unsubscribeConfirmPage(token));
});

app.post('/api/retention/unsubscribe', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const retention = require('./lib/retention-nudges');
  const userId = retention.userIdFromUnsubscribeToken(retentionUnsubscribeToken(req));
  if (!userId) {
    return res.status(400).type('html').send(retention.unsubscribePage('This unsubscribe link is not valid.'));
  }
  try {
    await retention.markUnsubscribed(userId);
  } catch (err) {
    console.error('[retention-nudges] unsubscribe failed', webhookHandlerErrorLabel(err));
    return res.status(500).type('html').send(retention.unsubscribePage('We could not unsubscribe you just now. Try the link again.'));
  }
  return res.type('html').send(retention.unsubscribePage('You are unsubscribed from FitMunch notes.'));
});

// Legacy pass-through: runs only for requests no earlier route handled.
// /api/* auth is enforced in api_server.js (authMiddleware), not here.
app.use((req, res, next) => {
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    try {
      const jwt = require('jsonwebtoken');
      const token = authHeader.slice(7);
      const decoded = require('./lib/session-token').verifySessionToken(token, jwtSecret());
      req.user = { id: decoded.userId, name: decoded.name };
    } catch (e) {
      req.user = null;
    }
  } else {
    req.user = null;
  }
  next();
});

// Unmatched /api/* → JSON 404 (consistent for clients and tools)
app.use((req, res, next) => {
  if ((req.path.startsWith('/api') || req.originalUrl.startsWith('/api')) && !res.headersSent) {
    return res.status(404).json({ success: false, error: 'Not found' });
  }
  next();
});

// Central error handler — JSON for /api, otherwise fall through to Express default
app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }
  const isApi = req.path.startsWith('/api') || req.originalUrl.startsWith('/api');
  if (!isApi) {
    return next(err);
  }
  const jsonParseError = err && (
    err.type === 'entity.parse.failed'
    || (err instanceof SyntaxError && Number(err.status || err.statusCode) === 400)
  );
  if (jsonParseError) {
    console.error('Invalid JSON body');
    return res.status(400).json({ success: false, error: 'Invalid JSON' });
  }
  const receiptPath = String(req.originalUrl || req.url || '').split('?')[0];
  const tooLarge = err && (err.type === 'entity.too.large' || Number(err.status || err.statusCode) === 413);
  if (tooLarge && /\/api\/receipt(?:\/|$)/.test(receiptPath)) {
    return res.status(413).json({
      success: false,
      error: require('./lib/receipt-image').TOO_LARGE_MESSAGE,
    });
  }
  console.error(err);
  let code = Number(err.status || err.statusCode);
  if (!Number.isFinite(code) || code < 400 || code >= 600) code = 500;
  if (code >= 500 || isInternalLeak(err && err.message)) {
    return res.status(code >= 500 ? code : 500).json({ success: false, error: GENERIC_API_ERROR });
  }
  res.status(code).json({ success: false, error: err.message || 'Error' });
});

// Catch-all for unmatched non-API routes → custom 404 page
app.use((req, res, next) => {
  if (res.headersSent) return next();
  res.set('Cache-Control', 'no-store');
  res.status(404).sendFile(NOT_FOUND_PAGE);
});

const port = process.env.PORT || 5000;

// Vercel (and tests) load this module without listening; `node server.js` / Railway start the server.
if (require.main === module) {
  app.listen(port, '0.0.0.0', () => {
    console.log(`🚀 FitMunch running on port ${port}`);
  }).on('error', (err) => {
    console.error('❌ Failed to start server:', err.message);
    process.exit(1);
  });

  process.on('SIGTERM', () => {
    console.log('SIGTERM received, shutting down gracefully');
    process.exit(0);
  });

  process.on('SIGINT', () => {
    console.log('SIGINT received, shutting down gracefully');
    process.exit(0);
  });
}

function setStripeForTests(next) {
  stripe = next;
  resetCheckoutGuardsForTests();
  stripeEvents.resetStripeEventsForTests();
  require('./lib/guest-claim').resetGuestClaimsForTests();
  require('./lib/retention-nudges').resetRetentionForTests();
  require('./lib/onboarding-emails').resetOnboardingForTests();
}

function setClaimResendObserverForTests(fn) {
  // No-op outside tests so a mistaken require cannot install a production observer.
  if (process.env.NODE_ENV !== 'test') return;
  claimResendObserver = typeof fn === 'function' ? fn : null;
}

module.exports = app;
module.exports._private = {
  setClaimResendObserverForTests,
  rateLimitKey,
  subscriptionTierUpdateFromStripe,
  setStripeForTests,
  PRICE_IDS,
  jwtSecret,
  behindTrustedProxy,
};
