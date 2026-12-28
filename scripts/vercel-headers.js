'use strict';

/**
 * vercel.json "headers" are generated from lib/security-headers.js.
 * public/*.html is served by the Vercel CDN before the /api rewrite, so
 * Express never sets headers on those files. These rules give the CDN the
 * same set Express sends, so the policy lives in one place.
 *
 *   node scripts/vercel-headers.js          print the rules
 *   node scripts/vercel-headers.js --write  rewrite vercel.json
 *   node scripts/vercel-headers.js --check  exit 1 if vercel.json has drifted
 *
 * test_server_api.js fails if vercel.json is not exactly this output.
 */

const fs = require('fs');
const path = require('path');
const {
  CONTENT_SECURITY_POLICY,
  X_FRAME_OPTIONS,
  PERMISSIONS_POLICY,
  REFERRER_POLICY,
  HSTS,
  CONTENT_TYPE_OPTIONS,
} = require('../lib/security-headers');
const {
  MARKETING_CACHE,
  MARKETING_CDN,
  ASSET_CACHE,
  ASSET_CDN,
  isPrivatePath,
  isPriceDocument,
  publicAssetPaths,
} = require('../lib/http-cache');

const SITE_ORIGIN = 'https://www.fitmunch.com.au';

// Helmet adds these on every Express response (see server.js helmet config).
// test_server_api.js compares them with a live Express response.
const HELMET_DEFAULTS = [
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Resource-Policy', value: 'cross-origin' },
  { key: 'Origin-Agent-Cluster', value: '?1' },
  { key: 'X-DNS-Prefetch-Control', value: 'off' },
  { key: 'X-Download-Options', value: 'noopen' },
  { key: 'X-Permitted-Cross-Domain-Policies', value: 'none' },
  { key: 'X-XSS-Protection', value: '0' },
];

// The CDN adds Access-Control-Allow-Origin: * to static files by default.
// Every static HTML page in public/ gets the site origin instead. Sources are
// literal paths (no patterns) so #51's ship-safety check can evaluate them.
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function staticHtmlPaths(dir = PUBLIC_DIR, prefix = '/') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      out.push(...staticHtmlPaths(path.join(dir, entry.name), `${prefix}${entry.name}/`));
    } else if (entry.name.endsWith('.html')) {
      out.push(prefix + entry.name);
      if (entry.name === 'index.html') out.push(prefix === '/' ? '/' : prefix);
    }
  }
  return out;
}

// Static pages Express never sees; test_server_api.js checks each one.
const STATIC_PAGES = ['/login.html', '/app.html', '/success.html'];

// Paths that carry a secret in the URL (reset link, guest claim, checkout
// session id) must not leak it in the Referer header.
const NO_REFERRER_PATHS = ['/login', '/login.html', '/login-billing.html', '/success.html', '/checkout/success'];

// The sign-in page must not be indexed. The CDN serves public/login.html
// before Express, so the header has to live in vercel.json too.
const NOINDEX_PATHS = ['/login', '/login.html'];

function buildHeaderRules() {
  const rules = [
    {
      source: '/(.*)',
      headers: [
        { key: 'Content-Security-Policy', value: CONTENT_SECURITY_POLICY },
        { key: 'X-Frame-Options', value: X_FRAME_OPTIONS },
        { key: 'X-Content-Type-Options', value: CONTENT_TYPE_OPTIONS },
        { key: 'Referrer-Policy', value: REFERRER_POLICY },
        { key: 'Strict-Transport-Security', value: HSTS },
        { key: 'Permissions-Policy', value: PERMISSIONS_POLICY },
        ...HELMET_DEFAULTS,
      ],
    },
  ];
  const htmlPaths = staticHtmlPaths();
  // The file lives outside public/ so the CDN cannot answer 200. Express
  // returns 404. The header still has to say no-store for that response.
  if (!htmlPaths.includes('/404.html')) htmlPaths.push('/404.html');
  const sources = [...new Set([...htmlPaths, ...NO_REFERRER_PATHS])].sort();
  for (const source of sources) {
    const headers = [];
    if (htmlPaths.includes(source)) {
      headers.push({ key: 'Access-Control-Allow-Origin', value: SITE_ORIGIN });
    }
    if (NO_REFERRER_PATHS.includes(source)) {
      headers.push({ key: 'Referrer-Policy', value: 'no-referrer' });
    }
    if (NOINDEX_PATHS.includes(source)) {
      headers.push({ key: 'X-Robots-Tag', value: 'noindex, nofollow' });
    }
    const priced = source.endsWith('.html') || source === '/' || source.endsWith('/');
    if (isPrivatePath(source) || isPriceDocument(source)) {
      headers.push({ key: 'Cache-Control', value: 'no-store' });
    } else if (priced) {
      headers.push({ key: 'Cache-Control', value: MARKETING_CACHE });
      headers.push({ key: 'Vercel-CDN-Cache-Control', value: MARKETING_CDN });
    }
    rules.push({ source, headers });
  }
  // /help is not a file. The 301 to /support still has to send Cache-Control.
  rules.push({
    source: '/help',
    headers: [
      { key: 'Cache-Control', value: MARKETING_CACHE },
      { key: 'Vercel-CDN-Cache-Control', value: MARKETING_CDN },
    ],
  });
  for (const source of publicAssetPaths()) {
    if (/[()*:?+]/.test(source)) {
      throw new Error(`asset path is not a literal header source: ${source}`);
    }
    rules.push({
      source,
      headers: [
        { key: 'Cache-Control', value: ASSET_CACHE },
        { key: 'Vercel-CDN-Cache-Control', value: ASSET_CDN },
      ],
    });
  }
  return rules;
}

const VERCEL_JSON = path.join(__dirname, '..', 'vercel.json');

function render(config) {
  return JSON.stringify(config, null, 2) + '\n';
}

function expectedVercelJson() {
  const config = JSON.parse(fs.readFileSync(VERCEL_JSON, 'utf8'));
  config.headers = buildHeaderRules();
  return render(config);
}

if (require.main === module) {
  const arg = process.argv[2];
  if (arg === '--write') {
    fs.writeFileSync(VERCEL_JSON, expectedVercelJson());
  } else if (arg === '--check') {
    if (fs.readFileSync(VERCEL_JSON, 'utf8') !== expectedVercelJson()) {
      console.error('vercel.json headers are out of date. Run: node scripts/vercel-headers.js --write');
      process.exit(1);
    }
  } else {
    process.stdout.write(JSON.stringify(buildHeaderRules(), null, 2) + '\n');
  }
}

module.exports = {
  SITE_ORIGIN,
  HELMET_DEFAULTS,
  STATIC_PAGES,
  staticHtmlPaths,
  NO_REFERRER_PATHS,
  NOINDEX_PATHS,
  buildHeaderRules,
  expectedVercelJson,
};
