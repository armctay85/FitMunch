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

function validateUnsubscribeUrl(url) {
  if (typeof url !== 'string' || /[\s\r\n]/.test(url)) return { ok: false, reason: 'invalid_unsubscribe_url' };
  if (!/^https:\/\/[^/\s]+/i.test(url)) return { ok: false, reason: 'invalid_unsubscribe_url' };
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
    const out = kind
      ? await db.query('SELECT * FROM email_dry_run_log WHERE kind = $1 ORDER BY id DESC LIMIT $2', [kind, lim])
      : await db.query('SELECT * FROM email_dry_run_log ORDER BY id DESC LIMIT $1', [lim]);
    return (out.rows || []).slice(0, lim);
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

function checkSuppression(userRow) {
  const row = userRow && typeof userRow === 'object' ? userRow : {};
  const s = settingsOf(row);
  const nested = s.email && typeof s.email === 'object' && !Array.isArray(s.email) ? s.email : {};
  let globalReason = null;
  for (const key of ['unsubscribed', 'suppressed', 'bounced', 'complained']) {
    const camel = 'email' + key.charAt(0).toUpperCase() + key.slice(1);
    for (const src of [row, s, nested]) {
      if (src[key] === true || src[camel] === true || src['email_' + key] === true) { globalReason = globalReason || key; }
    }
  }
  const coachBriefOptOut = s.coachBriefOptOut === true || s.coach_brief_opt_out === true || nested.coachBriefOptOut === true;
  return {
    globalBlocked: !!globalReason,
    globalReason,
    coachBriefOptOut,
    coachBriefBlocked: !!globalReason || coachBriefOptOut,
  };
}

module.exports = {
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
