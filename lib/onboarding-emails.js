'use strict';

/**
 * Day 1 and Day 7 onboarding emails. One send per user per step, ever.
 * Runs on the same daily cron as the trial reminders and retention nudges.
 *
 * DRY_RUN is hard-on: the pass logs what it would send and never calls Resend.
 * Sending stays off until it is separately approved.
 *
 * Day 1: account is at least 24 hours old and fewer than 3 Sydney calendar days old.
 * Day 7: account is 7 to 9 Sydney calendar days old.
 *
 * Strict emailConsent === true is required (set by the signup checkbox). Users
 * without it are skipped as no_consent. Opt-outs (unsubscribed, suppressed,
 * bounced, complained) are honoured with the retention rule, and
 * every email carries the signed retention unsubscribe link.
 *
 * Deleted accounts are hard-deleted from users, so only rows that exist now load.
 * The day 7 email is not a trial-end reminder: no end date, no charge wording.
 */

const { FITMUNCH_SENDER_LINE } = require('./email-dry-run-sink');
const { sydneyDaysSince, emailBlockReason } = require('./retention-nudges');

// Hard-on for this change. Do not read an env var to turn sending on.
const DRY_RUN = true;

const HOUR_MS = 60 * 60 * 1000;
const APP_URL = 'https://www.fitmunch.com.au/app.html';
const SHOPPING_URL = 'https://www.fitmunch.com.au/app.html#shopping';
const PRICING_URL = 'https://www.fitmunch.com.au/pricing';
const REPLY_LINE = 'If you get stuck, reply to this email. We reply within one business day.';
const SIGN_OFF = 'FitMunch support';

const STEPS = Object.freeze({
  day1: { kind: 'onboarding_day1' },
  day7: { kind: 'onboarding_day7' },
});

const sends = new Map();
let loaderOverride = null;
let nowOverride = null;

function sendKeyFor(step, userId) {
  return `onboarding:${step}:${userId}`;
}

function toMs(value) {
  if (value == null || value === '') return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

const MAX_NAME = 40;

// Names that carry markup or template characters get a plain "Hi," greeting.
function looksLikeMarkup(text) {
  return /[<>&"`{}[\]\\“”]/.test(text);
}

function firstName(name) {
  const clean = String(name || '').replace(/[\r\n\t]+/g, ' ').trim();
  if (!clean || looksLikeMarkup(clean)) return '';
  const first = clean.split(/\s+/)[0] || '';
  return first.slice(0, MAX_NAME);
}

function validEmail(email) {
  const value = String(email || '').trim();
  return Boolean(value) && value.includes('@') && !/[\s,;<>]/.test(value);
}

function smokeIds() {
  return String(process.env.SMOKE_ACCOUNT_IDS || '').split(',').map((v) => v.trim()).filter(Boolean);
}

function stepForUser(createdMs, nowMs) {
  const days = sydneyDaysSince(createdMs, nowMs);
  if (days == null) return '';
  if (days >= 7 && days <= 9) return 'day7';
  if (days < 3 && nowMs - createdMs >= 24 * HOUR_MS) return 'day1';
  return '';
}

function selectDueOnboarding(users, nowMs) {
  const due = [];
  const skipped = [];
  const smoke = smokeIds();
  for (const user of Array.isArray(users) ? users : []) {
    if (!user || user.id == null || user.id === '') {
      skipped.push({ id: '', reason: 'no_user' });
      continue;
    }
    const id = String(user.id);
    if (smoke.includes(id.trim())) {
      skipped.push({ id, reason: 'smoke' });
      continue;
    }
    if (!validEmail(user.email)) {
      skipped.push({ id, reason: 'no_email' });
      continue;
    }
    const blocked = emailBlockReason(user);
    if (blocked) {
      skipped.push({ id, reason: blocked });
      continue;
    }
    const createdMs = toMs(user.createdAt || user.created_at);
    if (createdMs == null) {
      skipped.push({ id, reason: 'no_created_at' });
      continue;
    }
    const step = stepForUser(createdMs, nowMs);
    if (!step) {
      skipped.push({ id, reason: 'outside_window' });
      continue;
    }
    due.push({
      userId: id,
      email: String(user.email).trim(),
      name: user.name || '',
      step,
      kind: STEPS[step].kind,
      sendKey: sendKeyFor(step, id),
    });
  }
  return { due, skipped };
}

function buildOnboardingEmail({ step, name, userId } = {}) {
  const emailApi = require('../server/email');
  const first = firstName(name);
  const greeting = first ? `Hi ${first},` : 'Hi,';
  let subject;
  let headline;
  let lede;
  let lines;
  let buttonUrl;
  let buttonLabel;
  if (step === 'day1') {
    subject = 'Start your first FitMunch plan';
    headline = 'Start your first plan';
    lede = 'Your first week starts with one meal plan.';
    lines = [
      'Welcome to FitMunch. The first thing to do is build a plan: sign in, add your details, and save a meal plan you can follow this week.',
      'Once the plan is saved, open its shopping list so your shop matches the plan.',
    ];
    buttonUrl = APP_URL;
    buttonLabel = 'Build my plan';
  } else if (step === 'day7') {
    subject = 'Turn your plan into a grocery list';
    headline = 'Turn your plan into a grocery list';
    lede = 'A quick recap of what FitMunch gives you.';
    lines = [
      'If you already have a meal plan, open it and use the grocery list so your shop matches the macros in the plan. If you have not made a plan yet, sign in and build one first.',
      'FitMunch gives you a meal plan built around your macros, a shopping list that follows it, and training you can log alongside.',
      'When you are ready for more, Premium is on the pricing page and in Billing in the app.',
    ];
    buttonUrl = PRICING_URL;
    buttonLabel = 'See Premium';
  } else {
    return null;
  }
  const paragraphs = [greeting, ...lines, REPLY_LINE, SIGN_OFF];
  const url = userId ? require('./retention-nudges').unsubscribeUrl(userId) : '';
  const built = emailApi.brandedNote({ headline, lede, paragraphs, buttonUrl, buttonLabel, senderLine: FITMUNCH_SENDER_LINE });
  const linkUrl = step === 'day1' ? SHOPPING_URL : APP_URL;
  const linkLabel = step === 'day1' ? 'Shopping list' : 'Open the app';
  const safeUrl = emailApi.escapeHtml(linkUrl);
  const linkHtml = `<p style="font-size:14px;color:#3d4f45;margin:16px 0 0">${linkLabel}: <a href="${safeUrl}" style="color:#16803c">${safeUrl}</a></p>`;
  const footer = '<p style="font-size:13px;color:#8a9a91;border-top:1px solid #cfd9d2;padding-top:16px;margin-top:24px">';
  const base = {
    bodyText: built.bodyText,
    bodyHtml: built.bodyHtml.includes(footer)
      ? built.bodyHtml.replace(footer, `${linkHtml}\n    ${footer}`)
      : built.bodyHtml.replace(/<\/body>/i, `${linkHtml}</body>`),
  };
  const note = emailApi.attachUnsubscribe(base, url);
  const extra = step === 'day1'
    ? `\nShopping list: ${SHOPPING_URL}\n`
    : `\nOpen the app: ${APP_URL}\n`;
  return {
    subject,
    bodyHtml: note.bodyHtml,
    bodyText: `${note.bodyText.replace(/\s*$/, '')}\n${extra}`,
    listUnsubscribe: url,
  };
}

async function sendPool() {
  if (!process.env.DATABASE_URL) return null;
  const { ensureSchema, getPool } = require('./db-migrate');
  const ready = await ensureSchema();
  if (!ready) return null;
  return getPool();
}

// While DRY_RUN is on, claims are recorded as 'dry_run'. Only 'sent' and
// 'logged' rows block a send, so a later live send upgrades a dry_run row.
function claimStatus() {
  return DRY_RUN ? 'dry_run' : 'logged';
}

async function claimSend(row) {
  const status = claimStatus();
  const pool = await sendPool();
  if (!pool) {
    const existing = sends.get(row.sendKey);
    if (existing && !(existing.status === 'dry_run' && status !== 'dry_run')) return false;
    sends.set(row.sendKey, { ...row, status });
    return true;
  }
  const inserted = await pool.query(
    `INSERT INTO retention_nudge_sends (send_key, user_id, kind, status)
     VALUES ($1, $2::uuid, $3, $4)
     ON CONFLICT (send_key) DO UPDATE SET status = EXCLUDED.status
     WHERE retention_nudge_sends.status = 'dry_run' AND EXCLUDED.status <> 'dry_run'`,
    [row.sendKey, row.userId, row.kind, status]
  );
  return inserted.rowCount > 0;
}

async function releaseSend(sendKey) {
  const pool = await sendPool();
  if (!pool) {
    const existing = sends.get(sendKey);
    if (existing && existing.status === claimStatus()) sends.delete(sendKey);
    return;
  }
  await pool.query(
    `DELETE FROM retention_nudge_sends WHERE send_key = $1 AND status = $2`,
    [sendKey, claimStatus()]
  );
}

async function loadCandidates() {
  if (loaderOverride) return loaderOverride();
  if (!process.env.DATABASE_URL) return [];
  const pool = await sendPool();
  if (!pool) return [];
  // Only rows that exist now: deleted accounts are hard-deleted from users.
  // Nine days back covers day 7 through day 9 whatever the Sydney offset.
  const result = await pool.query(
    `SELECT u.id, u.email, u.name, u.settings, u.created_at AS "createdAt"
       FROM users u
      WHERE u.created_at <= now() - interval '24 hours'
        AND u.created_at > now() - interval '11 days'
        AND COALESCE(u.role, 'client') = 'client'
        AND u.pt_id IS NULL`
  );
  return result.rows || [];
}

/**
 * Send one built email. DRY_RUN is hard-on, so this only logs and returns.
 * The send function is not reachable while DRY_RUN is true.
 */
async function deliver(item, built) {
  const emailApi = require('../server/email');
  const headers = emailApi.listUnsubscribeHeaders(built.listUnsubscribe);
  if (DRY_RUN) {
    console.log(`[onboarding-emails] dry-run step=${item.step} user=${item.userId} subject=${built.subject}`);
    return { success: true, dryRun: true, subject: built.subject, headers };
  }
  /* istanbul ignore next: unreachable while DRY_RUN is hard-on */
  return emailApi.sendEmail({
    to: item.email,
    subject: built.subject,
    bodyHtml: built.bodyHtml,
    bodyText: built.bodyText,
    idempotencyKey: item.sendKey,
    headers,
  });
}

async function runOnboardingEmails({ nowMs, users } = {}) {
  const now = Number.isFinite(nowMs) ? nowMs : (nowOverride != null ? nowOverride : Date.now());
  const list = Array.isArray(users) ? users : await loadCandidates();
  const { due, skipped } = selectDueOnboarding(list, now);
  let queued = 0;
  let skippedCount = skipped.length;
  for (const item of due) {
    const built = buildOnboardingEmail({ step: item.step, name: item.name, userId: item.userId });
    if (!built || !built.listUnsubscribe) {
      skippedCount += 1;
      continue;
    }
    if (!(await claimSend(item))) {
      skippedCount += 1;
      continue;
    }
    let result;
    try {
      result = await deliver(item, built);
    } catch (err) {
      await releaseSend(item.sendKey);
      throw err;
    }
    if (!(result && result.success === true && result.dryRun === true)) {
      await releaseSend(item.sendKey);
      skippedCount += 1;
      continue;
    }
    queued += 1;
  }
  return { dryRun: DRY_RUN, checked: list.length, queued, skipped: skippedCount, sent: 0 };
}

function setLoaderForTests(fn) {
  if (process.env.NODE_ENV === 'production') return;
  loaderOverride = typeof fn === 'function' ? fn : null;
}

function setNowForTests(ms) {
  if (process.env.NODE_ENV === 'production') return;
  nowOverride = Number.isFinite(ms) ? ms : null;
}

function resetOnboardingForTests() {
  sends.clear();
  loaderOverride = null;
  nowOverride = null;
}

function loggedSendForTests(sendKey) {
  return sends.get(sendKey) || null;
}

module.exports = {
  DRY_RUN,
  APP_URL,
  SHOPPING_URL,
  PRICING_URL,
  sendKeyFor,
  stepForUser,
  selectDueOnboarding,
  buildOnboardingEmail,
  claimSendForTests: (row) => claimSend(row),
  seedSendForTests: (key, status) => {
    if (process.env.NODE_ENV !== 'production') sends.set(key, { sendKey: key, status });
  },
  runOnboardingEmails,
  setLoaderForTests,
  setNowForTests,
  resetOnboardingForTests,
  loggedSendForTests,
};
