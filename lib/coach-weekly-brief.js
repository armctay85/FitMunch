'use strict';

/**
 * Coach weekly brief (Bolt-On 2). One summary per active coach, built only from
 * the roster metrics that GET /api/clients already shows. No AI, no invented
 * numbers. DRY_RUN is hard-on: this module logs what it would send and never
 * calls Resend, SMTP, server/email.js or any other email API.
 *
 * Dry-run rows go into retention_nudge_sends with status 'dry_run'. A later live
 * send (status 'sent') can take over that row, but a dry run never overwrites a
 * live row, so recording a dry run cannot suppress a real send.
 */

const { attachMetrics } = require('./coach-roster-metrics');
const { sydneyDay } = require('./review-window');

// Hard-on for this change. Do not read an env var to turn sending on.
const DRY_RUN = true;

const KIND = 'coach_weekly_brief';
const SITE = 'https://www.fitmunch.com.au';
// Placeholder used when no signing secret is configured. A hook only.
const UNSUBSCRIBE_PLACEHOLDER = `${SITE}/api/coach/brief-unsubscribe?token=...`;
const FALLBACK_PRACTICE = 'your coaching practice';

// In-memory fallback when the table or database is unavailable.
const memorySends = new Map();

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

/** Strip control characters and collapse whitespace so one field cannot break a line or header. */
function plain(value) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Sydney week label for the Monday on or before `now`, e.g. week-of-2026-06-15. */
function weekLabel(now = new Date()) {
  const today = sydneyDay(now);
  const [y, m, d] = today.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 Sunday
  const back = (dow + 6) % 7;
  return `week-of-${sydneyDay(new Date(Date.UTC(y, m - 1, d - back, 3, 0, 0)))}`;
}

function sendKeyFor(ptId, label) {
  return `coach_brief:${ptId}:${label}`;
}

function unsubscribeUrlFor(ptId) {
  try {
    const url = require('./retention-nudges').unsubscribeUrl(ptId);
    if (url) return url;
  } catch (_) { /* fall through to the documented placeholder */ }
  return UNSUBSCRIBE_PLACEHOLDER;
}

function lastLoggedText(raw) {
  if (raw == null || raw === '') return 'No logs yet';
  const dt = raw instanceof Date ? raw : new Date(raw);
  if (Number.isNaN(dt.getTime())) return 'No logs yet';
  return sydneyDay(dt);
}

function trendText(trend) {
  if (trend === 'up') return 'Calories trending up';
  if (trend === 'down') return 'Calories trending down';
  if (trend === 'flat') return 'Calories steady';
  return 'No data';
}

/** Pure. One row of display values per client, using only the metric values. */
function briefRow(client) {
  const name = plain(client && client.name) || 'Client';
  const compliance = client && Number.isFinite(Number(client.compliance_7d)) ? Number(client.compliance_7d) : null;
  const streak = client && Number.isFinite(Number(client.log_streak)) ? Number(client.log_streak) : null;
  return {
    name,
    compliance: compliance === null ? 'No data' : `${compliance}%`,
    streak: streak === null ? 'No data' : `${streak} ${streak === 1 ? 'day' : 'days'}`,
    trend: trendText(client && client.kcal_trend),
    lastLogged: lastLoggedText(client && client.last_logged),
  };
}

/**
 * Pure builder. `clients` are rows already carrying metrics (attachMetrics output).
 * Returns the message object. Nothing here sends anything.
 */
function buildCoachBrief({ coach = {}, practiceName, clients = [], now = new Date(), unsubscribeUrl } = {}) {
  const coachName = plain(coach.name);
  const practice = plain(practiceName) || coachName || FALLBACK_PRACTICE;
  const greeting = coachName || 'there';
  const label = weekLabel(now);
  const list = Array.isArray(clients) ? clients : [];
  const rows = list.map(briefRow);
  const count = rows.length;
  const unsub = unsubscribeUrl || unsubscribeUrlFor(coach.id);
  const subject = `Your weekly client brief: ${count} ${count === 1 ? 'client' : 'clients'}`;

  const textLines = [
    `Hi ${greeting},`,
    '',
    `Here is the weekly brief for ${practice}. You have ${count} active ${count === 1 ? 'client' : 'clients'}.`,
    '',
  ];
  for (const r of rows) {
    textLines.push(`${r.name}`);
    textLines.push(`  Days logged, last 7: ${r.compliance}`);
    textLines.push(`  Log streak: ${r.streak}`);
    textLines.push(`  Calorie trend: ${r.trend}`);
    textLines.push(`  Last logged: ${r.lastLogged}`);
    textLines.push('');
  }
  if (!rows.length) textLines.push('No active clients this week.', '');
  textLines.push('These figures match your FitMunch client roster.');
  textLines.push('');
  textLines.push('You are getting this because you coach clients on FitMunch.');
  textLines.push(`Unsubscribe: ${unsub}`);
  const text = textLines.join('\n');

  const rowHtml = rows.map((r) => `<tr>
<td style="padding:10px 8px;border-bottom:1px solid #e3eae5;font-weight:700">${escapeHtml(r.name)}</td>
<td style="padding:10px 8px;border-bottom:1px solid #e3eae5">${escapeHtml(r.compliance)}</td>
<td style="padding:10px 8px;border-bottom:1px solid #e3eae5">${escapeHtml(r.streak)}</td>
<td style="padding:10px 8px;border-bottom:1px solid #e3eae5">${escapeHtml(r.trend)}</td>
<td style="padding:10px 8px;border-bottom:1px solid #e3eae5">${escapeHtml(r.lastLogged)}</td>
</tr>`).join('\n');
  const table = rows.length
    ? `<table role="presentation" style="width:100%;border-collapse:collapse;font-size:14px">
<thead><tr style="text-align:left;color:#4a5a50">
<th style="padding:8px">Client</th><th style="padding:8px">Days logged, last 7</th><th style="padding:8px">Log streak</th><th style="padding:8px">Calorie trend</th><th style="padding:8px">Last logged</th>
</tr></thead>
<tbody>
${rowHtml}
</tbody></table>`
    : '<p style="margin:0">No active clients this week.</p>';
  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="font-family:system-ui,sans-serif;background:#eef2ee;margin:0;padding:24px;color:#0c1210">
<div style="max-width:640px;margin:0 auto;background:#fff;border:1px solid #cfd9d2;padding:24px">
<p style="margin:0 0 12px">Hi ${escapeHtml(greeting)},</p>
<p style="margin:0 0 16px">Here is the weekly brief for ${escapeHtml(practice)}. You have ${count} active ${count === 1 ? 'client' : 'clients'}.</p>
${table}
<p style="margin:16px 0 0;font-size:13px;color:#4a5a50">These figures match your FitMunch client roster.</p>
<p style="margin:24px 0 0;font-size:12px;color:#6b7a70">You are getting this because you coach clients on FitMunch. <a href="${escapeHtml(unsub)}">Unsubscribe</a></p>
</div>
</body>
</html>`;

  return {
    subject,
    text,
    html,
    headers: {
      'List-Unsubscribe': `<${unsub}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    weekLabel: label,
    clientCount: count,
  };
}

async function dbPool() {
  if (!process.env.DATABASE_URL) return null;
  const { ensureSchema, getPool } = require('./db-migrate');
  const ready = await ensureSchema();
  if (!ready) return null;
  return getPool();
}

/** Same query shape as GET /api/clients in api_server.js, restricted to active links. */
async function loadClients(pool, ptId) {
  const r = await pool.query(`
      SELECT u.id, u.name, u.email, u.created_at, pc.status, pc.phase, pc.joined_at,
        (SELECT COUNT(*) FROM meal_logs ml WHERE ml.user_id=u.id AND ml.date > NOW()-INTERVAL '7 days') as meals_7d,
        (SELECT COUNT(*) FROM workout_logs wl WHERE wl.user_id=u.id AND wl.date > NOW()-INTERVAL '7 days') as workouts_7d,
        (SELECT MAX(ml2.date) FROM meal_logs ml2 WHERE ml2.user_id=u.id) as last_logged,
        (SELECT MAX(pl.date) FROM progress_logs pl WHERE pl.user_id=u.id) as last_progress
      FROM pt_clients pc
      JOIN users u ON u.id=pc.client_id
      WHERE pc.pt_id=$1 AND COALESCE(pc.status, 'active') = 'active'
      ORDER BY pc.joined_at DESC
    `, [ptId]);
  const ids = r.rows.map((c) => c.id);
  let mealRows = [];
  let profileRows = [];
  let dayRows = [];
  if (ids.length) {
    mealRows = (await pool.query(
      `SELECT user_id, date, calories, protein FROM meal_logs
         WHERE user_id = ANY($1::uuid[]) AND date > NOW() - INTERVAL '16 days'`, [ids])).rows;
    dayRows = (await pool.query(
      `SELECT DISTINCT user_id, date FROM meal_logs
         WHERE user_id = ANY($1::uuid[]) AND date > NOW() - INTERVAL '400 days'`, [ids])).rows;
    profileRows = (await pool.query(
      'SELECT user_id, target_calories, target_protein FROM user_profiles WHERE user_id = ANY($1::uuid[])', [ids])).rows;
  }
  return { rows: r.rows, mealRows, profileRows, dayRows };
}

async function loadCoaches(pool) {
  const r = await pool.query(
    `SELECT u.id, u.name, u.settings
       FROM users u
      WHERE u.id IN (
        SELECT DISTINCT pt_id FROM pt_clients WHERE COALESCE(status, 'active') = 'active'
      )
      ORDER BY u.id`
  );
  return r.rows || [];
}

function coachUnsubscribed(coach) {
  let s = coach && coach.settings;
  if (typeof s === 'string') {
    try { s = JSON.parse(s); } catch (_) { s = null; }
  }
  if (!s || typeof s !== 'object') return false;
  const nested = s.email && typeof s.email === 'object' && !Array.isArray(s.email) ? s.email : {};
  for (const key of ['unsubscribed', 'suppressed', 'bounced', 'complained']) {
    const camel = 'email' + key.charAt(0).toUpperCase() + key.slice(1);
    for (const src of [coach, s, nested]) {
      if (src[key] === true || src[camel] === true || src['email_' + key] === true) return true;
    }
  }
  return false;
}

/**
 * Record a dry run. Never throws. Returns { recorded, duplicate }.
 * A live row (status other than dry_run) is never overwritten by a dry run, and a
 * later live send may replace a dry_run row.
 */
async function recordBrief(pool, { ptId, sendKey, day, status = 'dry_run' }) {
  if (pool) {
    try {
      const res = await pool.query(
        `INSERT INTO retention_nudge_sends (send_key, user_id, kind, sydney_day, status)
         VALUES ($1, $2::uuid, $3, $4::date, $5)
         ON CONFLICT (send_key) DO UPDATE
           SET status = EXCLUDED.status, sydney_day = EXCLUDED.sydney_day
           WHERE retention_nudge_sends.status = 'dry_run' AND EXCLUDED.status <> 'dry_run'`,
        [sendKey, ptId, KIND, day, status]
      );
      // rowCount 1 on insert, or on a live send replacing a dry_run row. 0 on a repeat dry run.
      return { recorded: true, duplicate: !(res && res.rowCount > 0) };
    } catch (_) { /* fall back to memory */ }
  }
  const existing = memorySends.get(sendKey);
  if (existing && !(existing === 'dry_run' && status !== 'dry_run')) return { recorded: true, duplicate: true };
  memorySends.set(sendKey, status);
  return { recorded: true, duplicate: false };
}

async function practiceNameFor(ptId, coachName) {
  try {
    const { getBranding } = require('./coach-store');
    const b = await getBranding(ptId);
    const name = plain(b && b.practiceName);
    if (name) return name;
  } catch (_) { /* use the coach name */ }
  return plain(coachName) || FALLBACK_PRACTICE;
}

async function runCoachWeeklyBriefs({ now } = {}) {
  const when = now instanceof Date ? now : new Date(Number.isFinite(now) ? now : Date.now());
  const label = weekLabel(when);
  const day = sydneyDay(when);
  const summary = {
    dryRun: DRY_RUN,
    week: label,
    coachesProcessed: 0,
    briefsBuilt: 0,
    sent: 0,
    skipped: 0,
    duplicates: 0,
    errors: 0,
  };
  let pool = null;
  try {
    pool = await dbPool();
  } catch (_) {
    pool = null;
  }
  if (!pool) return summary;

  let coaches = [];
  try {
    coaches = await loadCoaches(pool);
  } catch (_) {
    summary.errors += 1;
    return summary;
  }

  for (const coach of coaches) {
    summary.coachesProcessed += 1;
    try {
      if (coachUnsubscribed(coach)) { summary.skipped += 1; continue; }
      const data = await loadClients(pool, coach.id);
      const clients = attachMetrics(data.rows, data.mealRows, data.profileRows, when, data.dayRows);
      if (!clients.length) { summary.skipped += 1; continue; }
      const practiceName = await practiceNameFor(coach.id, coach.name);
      buildCoachBrief({ coach, practiceName, clients, now: when });
      summary.briefsBuilt += 1;
      const rec = await recordBrief(pool, { ptId: coach.id, sendKey: sendKeyFor(coach.id, label), day });
      if (rec.duplicate) summary.duplicates += 1;
      // Counts only. No client health detail and no email addresses in logs.
      console.log(`[coach-weekly-brief] dry-run coach=${coach.id} clients=${clients.length} week=${label}`);
    } catch (_) {
      summary.errors += 1;
    }
  }
  return summary;
}

function resetForTests() {
  memorySends.clear();
}

module.exports = {
  DRY_RUN,
  KIND,
  UNSUBSCRIBE_PLACEHOLDER,
  escapeHtml,
  weekLabel,
  sendKeyFor,
  buildCoachBrief,
  recordBrief,
  runCoachWeeklyBriefs,
  resetForTests,
};
