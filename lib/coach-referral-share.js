'use strict';

// Bolt-On 2 PR B: signed, opaque coach share refs for the progress card link.
// No DB writes, no tables. The ref carries only the encrypted pt uuid bytes and a short MAC.

const crypto = require('crypto');
const express = require('express');

const REF_RE = /^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{16}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function secret() {
  const real = process.env.COACH_SHARE_SECRET || process.env.JWT_SECRET;
  if (real) return real;
  // Fail closed in production: never sign with the dev fallback.
  if (process.env.NODE_ENV === 'production') throw new Error('share secret not configured');
  return 'fitmunch-dev-secret';
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function mac(ptId) {
  return b64url(crypto.createHmac('sha256', secret()).update('fm-coach-share-v1:' + ptId).digest()).slice(0, 16);
}

// The 16 uuid bytes are encrypted so the ref does not expose the internal pt id.
// AES-128-ECB over a single random-looking 16-byte block: deterministic, no IV needed.
function encKey() {
  return crypto.createHmac('sha256', secret()).update('fm-coach-share-enc-v1').digest().subarray(0, 16);
}

function encryptBytes(buf) {
  const c = crypto.createCipheriv('aes-128-ecb', encKey(), null);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(buf), c.final()]);
}

function decryptBytes(buf) {
  const d = crypto.createDecipheriv('aes-128-ecb', encKey(), null);
  d.setAutoPadding(false);
  return Buffer.concat([d.update(buf), d.final()]);
}

function makeShareRef(ptId) {
  if (typeof ptId !== 'string' || !UUID_RE.test(ptId)) throw new Error('invalid pt id');
  const lower = ptId.toLowerCase();
  return b64url(encryptBytes(Buffer.from(lower.replace(/-/g, ''), 'hex'))) + '.' + mac(lower);
}

// Returns the pt id (lowercase uuid) for a valid ref, else null.
function verifyShareRef(ref) {
  if (typeof ref !== 'string' || !REF_RE.test(ref)) return null;
  try { secret(); } catch (_) { return null; }
  const parts = ref.split('.');
  const enc = Buffer.from(parts[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (enc.length !== 16) return null;
  const h = decryptBytes(enc).toString('hex');
  const ptId = [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
  const a = Buffer.from(parts[1]);
  const b = Buffer.from(mac(ptId));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return ptId;
}

// Strip control characters, collapse whitespace (which also covers line separators), cap at 60
// in total. Longer names are cut on a word boundary where one exists, then end in "...".
function cleanName(v) {
  if (typeof v !== 'string') return '';
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length <= 60) return s;
  const room = s.slice(0, 57);
  let cut = room;
  if (s.charAt(57) !== ' ') {
    const sp = room.lastIndexOf(' ');
    if (sp > 0) cut = room.slice(0, sp);
  }
  cut = cut.replace(/[\s.,;:!?\-_'"]+$/, '');
  return (cut || room.trim()) + '...';
}

// Delegates to coach-store so there is a single shared pg pool.
async function endPoolForTests() {
  await require('./coach-store').endPoolForTests();
}

// Returns { name } for an existing coach, else null. Never throws.
async function resolveCoachShare(ref) {
  try {
    const ptId = verifyShareRef(ref);
    if (!ptId) return null;
    const store = require('./coach-store');
    const rawName = await store.getShareCoachName(ptId);
    if (rawName === null || rawName === undefined) return null;
    let name = cleanName(rawName);
    try {
      const branding = await store.getBranding(ptId);
      const practice = cleanName(branding && branding.practiceName);
      if (practice) name = practice;
    } catch (_) { /* fall back to the account name */ }
    return name ? { name } : null;
  } catch (_) {
    return null;
  }
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function renderSharePage(opts) {
  const coachName = opts && typeof opts.coachName === 'string' ? cleanName(opts.coachName) : '';
  const lead = coachName
    ? 'Shared by a client coached by ' + esc(coachName)
    : 'Shared from a FitMunch progress card';
  return `<!DOCTYPE html>
<html lang="en-AU">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#07130d">
<title>FitMunch Coach for personal trainers</title>
<style>
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;max-width:100%;overflow-x:hidden}
body{background:#07130d;color:#e9f3ec;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.6;min-height:100vh;display:flex;flex-direction:column}
main{flex:1;width:100%;max-width:640px;margin:0 auto;padding:48px 20px 24px}
.kicker{font-size:.78rem;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:#4ade80;margin:0 0 14px;overflow-wrap:anywhere}
h1{font-size:clamp(1.6rem,6vw,2.3rem);line-height:1.2;margin:0 0 16px}
p{color:#b6c9bc;margin:0 0 16px}
ul{margin:0 0 24px;padding-left:20px;color:#b6c9bc}
li{margin-bottom:8px}
.cta{display:flex;flex-wrap:wrap;gap:12px;margin-bottom:8px}
.btn{display:inline-block;padding:13px 20px;border-radius:6px;font-weight:600;text-decoration:none;border:1px solid #22c55e}
.btn-primary{background:#22c55e;color:#04120a}
.btn-ghost{color:#86efac}
.fm-brand{display:inline-flex;align-items:center;gap:0;color:#fff;font-size:1.25rem;font-weight:800;letter-spacing:-.04em;text-decoration:none;margin:0 0 28px}
.fm-brand img{width:32px;height:32px;display:block;margin-right:10px}
.fm-brand span{color:#4ade80}
a:focus-visible{outline:2px solid #86efac;outline-offset:3px}
footer{padding:20px;text-align:center;font-size:.8rem;color:#6f8a78;border-top:1px solid rgba(255,255,255,.08)}
</style>
</head>
<body>
<main>
<header><a class="fm-brand" href="/" aria-label="FitMunch"><img src="/assets/logo.svg" alt="" width="32" height="32"/>Fit<span>Munch</span></a></header>
<p class="kicker">${lead}</p>
<h1>FitMunch Coach for personal trainers</h1>
<p>FitMunch Coach helps personal trainers look after client nutrition without the spreadsheets.</p>
<ul>
<li>Set each client's targets and get a 7-day meal plan with a shopping list.</li>
<li>Send the plan as a branded share link or PDF.</li>
<li>See your whole client roster in one place.</li>
</ul>
<div class="cta">
<a class="btn btn-primary" href="/for-pts?utm_source=referral">See FitMunch Coach</a>
<a class="btn btn-ghost" href="/">Track your own food</a>
</div>
</main>
<footer>VIC, Australia</footer>
</body>
</html>
`;
}

const router = express.Router();
router.get('/coach-share', async (req, res) => {
  let coach = null;
  try {
    let ref = req.query && req.query.ref;
    if (Array.isArray(ref)) ref = ref[0];
    if (typeof ref !== 'string') ref = null;
    coach = ref ? await resolveCoachShare(ref) : null;
  } catch (_) { coach = null; }
  res.status(200)
    .set('Content-Type', 'text/html; charset=utf-8')
    .set('Cache-Control', 'no-store')
    .set('Referrer-Policy', 'no-referrer')
    .send(renderSharePage({ coachName: coach ? coach.name : '' }));
});

module.exports = { router, makeShareRef, verifyShareRef, resolveCoachShare, renderSharePage, endPoolForTests, REF_RE };
