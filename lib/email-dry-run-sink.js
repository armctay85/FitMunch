'use strict';
/**
 * Shared durable dry-run email sink and Spam Act / sender-of-record helper (WIL-45).
 * Mirrors the contract of the sibling project's email-compliance helper.
 * Nothing here sends mail or makes network calls. Live sending stays locked.
 * Only masked or hashed values are stored: no raw email, no unsubscribe URL or token, no body.
 */
const crypto = require('crypto');

const MAX_ENTRIES = 500;
const MAX_LIST = 200;
const MAX_SENDER = 200;
// Approved sender-of-record footer line and signup consent label (Drew, 24 Dec 2026, Section 3a-3c).
// The separator is U+00B7 (middle dot). The consent checkbox must be unticked by default.
const FITMUNCH_SENDER_LINE = 'FitMunch, a business of DEVELOOP (ABN 30 140 738 615) \u00b7 support@fitmunch.com.au';
const SIGNUP_CONSENT_LABEL = 'Email me tips and updates about getting started with FitMunch. You can unsubscribe any time.';
const LOCK_NOTE = 'Dry-run locked until Spam Act wording, sender of record, and Client #1 are approved.';

const memory = [];

function sha(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function maskEmail(addr) {
  const s = typeof addr === 'string' ? addr.trim() : '';
  const m = /^([^@\s]+)@([^@\s]+\.[^@\s]+)$/.exec(s);
  if (!m) return 'sha256:' + sha(s).slice(0, 16);
  return m[1].charAt(0) + '***@' + m[2];
}

function validateSenderLine(line) {
  const clean = String(line == null ? '' : line).replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_SENDER);
  if (!clean) return { ok: false, reason: 'missing_sender', value: '' };
  if (/\bpty\.?\s*ltd\b|\binc\.?\s*gst\b/i.test(clean)) return { ok: false, reason: 'banned_entity_wording', value: clean };
  return { ok: true, reason: null, value: clean };
}

const UNSUBSCRIBE_HOSTS = ['fitmunch.com.au', 'www.fitmunch.com.au'];

/**
 * Strict allowlist: https only, host exactly fitmunch.com.au or www.fitmunch.com.au (lowercase),
 * no credentials, no custom port. With { requireToken: true } a non-empty token query param is needed.
 */
function validateUnsubscribeUrl(url, { requireToken = false } = {}) {
  const bad = { ok: false, reason: 'invalid_unsubscribe_url' };
  if (typeof url !== 'string' || /[\s\u0000-\u001f\u007f]/.test(url)) return bad;
  let u;
  try { u = new URL(url); } catch (_) { return bad; }
  if (u.protocol !== 'https:') return bad;
  if (u.username || u.password || u.port) return bad;
  const m = /^https:\/\/([^/?#@]+)/.exec(url);
  if (!m || !UNSUBSCRIBE_HOSTS.includes(m[1])) return bad;
  if (requireToken && !String(u.searchParams.get('token') || '').trim()) return { ok: false, reason: 'missing_unsubscribe_token' };
  return { ok: true, reason: null };
}

function complianceStatus({ env = process.env, unsubscribeUrl } = {}) {
  const raw = env && typeof env.EMAIL_SENDER_LINE === 'string' ? env.EMAIL_SENDER_LINE : '';
  const sender = validateSenderLine(raw);
  const unsub = validateUnsubscribeUrl(unsubscribeUrl);
  return {
    senderConfigured: !!raw.trim(),
    senderOk: sender.ok,
    senderReason: sender.reason,
    unsubscribeOk: unsub.ok,
    readyForLive: false,
    liveLocked: true,
    note: LOCK_NOTE,
  };
}

function toDryRunSinkPayload({ kind, userId, recipient, subject, text, status, reason } = {}) {
  return {
    sink: 'dry_run',
    kind: kind || null,
    userIdHash: userId ? sha(userId).slice(0, 16) : null,
    recipient: maskEmail(recipient),
    contentSha256: sha(String(subject == null ? '' : subject) + '\u0000' + String(text == null ? '' : text)),
    status: status || null,
    reason: reason || null,
    dryRun: true,
    timestamp: new Date().toISOString(),
  };
}

const ensuredDbs = new WeakSet();

async function ensureDryRunLogTable(db) {
  if (ensuredDbs.has(db)) return;
  await db.query(`CREATE TABLE IF NOT EXISTS email_dry_run_log (
    id BIGSERIAL PRIMARY KEY,
    kind TEXT,
    user_id_hash TEXT,
    recipient_masked TEXT,
    content_sha256 TEXT,
    status TEXT,
    reason TEXT,
    dry_run BOOLEAN NOT NULL DEFAULT TRUE CHECK (dry_run = TRUE),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  ensuredDbs.add(db);
}

async function recordDryRunSink(db, entry) {
  const row = toDryRunSinkPayload(entry || {});
  if (db && typeof db.query === 'function') {
    try {
      await ensureDryRunLogTable(db);
      await db.query(
        'INSERT INTO email_dry_run_log (kind, user_id_hash, recipient_masked, content_sha256, status, reason, dry_run) VALUES ($1, $2, $3, $4, $5, $6, TRUE)',
        [row.kind, row.userIdHash, row.recipient, row.contentSha256, row.status, row.reason]
      );
      return { ok: true, row, persisted: true };
    } catch (_) {
      return { ok: false, row, persisted: false, error: 'dry_run_sink_persist_failed' };
    }
  }
  memory.push(row);
  while (memory.length > MAX_ENTRIES) memory.shift();
  return { ok: true, row, persisted: false };
}

function boundedLimit(limit) {
  const n = Number(limit);
  if (!Number.isFinite(n) || n < 1) return 50;
  return Math.min(Math.floor(n), MAX_LIST);
}

async function listDryRunSink(db, { kind, limit } = {}) {
  const lim = boundedLimit(limit);
  if (db && typeof db.query === 'function') {
    try {
      const out = kind
        ? await db.query('SELECT * FROM email_dry_run_log WHERE kind = $1 ORDER BY id DESC LIMIT $2', [kind, lim])
        : await db.query('SELECT * FROM email_dry_run_log ORDER BY id DESC LIMIT $1', [lim]);
      return (out.rows || []).slice(0, lim);
    } catch (_) {
      console.error('dry_run_sink_read_failed');
      return [];
    }
  }
  const rows = kind ? memory.filter((r) => r.kind === kind) : memory.slice();
  return rows.slice(-lim).reverse();
}

function clearDryRunMemoryForTests() {
  memory.length = 0;
}

function settingsOf(userRow) {
  let s = userRow && userRow.settings;
  if (typeof s === 'string') { try { s = JSON.parse(s); } catch (_) { s = null; } }
  return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
}

// true, 1, "true" and "1" (case-insensitive, trimmed) all count as set.
function flagSet(v) {
  if (v === true || v === 1) return true;
  if (typeof v === 'string') { const t = v.trim().toLowerCase(); return t === 'true' || t === '1'; }
  return false;
}

function checkSuppression(userRow) {
  // Fails closed: with no user row we cannot know the person is not suppressed.
  if (!userRow || typeof userRow !== 'object' || Array.isArray(userRow)) {
    return {
      globalBlocked: true,
      globalReason: 'missing_user_row',
      coachBriefOptOut: false,
      coachBriefBlocked: true,
      briefBlocked: true,
      reason: 'missing_user_row',
    };
  }
  const row = userRow;
  const s = settingsOf(row);
  const nested = s.email && typeof s.email === 'object' && !Array.isArray(s.email) ? s.email : {};
  let globalReason = null;
  for (const key of ['unsubscribed', 'suppressed', 'bounced', 'complained']) {
    const camel = 'email' + key.charAt(0).toUpperCase() + key.slice(1);
    for (const src of [row, s, nested]) {
      if (flagSet(src[key]) || flagSet(src[camel]) || flagSet(src['email_' + key])) { globalReason = globalReason || key; }
    }
  }
  const coachBriefOptOut = flagSet(s.coachBriefOptOut) || flagSet(s.coach_brief_opt_out) || flagSet(nested.coachBriefOptOut);
  return {
    globalBlocked: !!globalReason,
    globalReason,
    coachBriefOptOut,
    coachBriefBlocked: !!globalReason || coachBriefOptOut,
  };
}

module.exports = {
  FITMUNCH_SENDER_LINE,
  SIGNUP_CONSENT_LABEL,
  MAX_ENTRIES,
  maskEmail,
  validateSenderLine,
  validateUnsubscribeUrl,
  complianceStatus,
  toDryRunSinkPayload,
  ensureDryRunLogTable,
  recordDryRunSink,
  listDryRunSink,
  checkSuppression,
  clearDryRunMemoryForTests,
};
