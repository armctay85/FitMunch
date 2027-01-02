'use strict';

/**
 * One AI weekly review per user per ISO week, kept on users.settings.weeklyReview.
 * It goes with the account on delete and is dropped when AI consent is withdrawn.
 */

const crypto = require('crypto');
const { sydneyDay } = require('../lib/review-window');
const { parseSettings } = require('../lib/ai-data-consent');

const KEY = 'weeklyReview';

/** ISO 8601 week of the Sydney date, like 2026-W53. */
function isoWeek(now = new Date()) {
  const [y, m, d] = sydneyDay(now).split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d));
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
  const year = day.getUTCFullYear();
  const week = Math.ceil(((day.getTime() - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** A review written under other diet or allergy filters, or before a low BMI, is never served again. */
function basisOf(filters, profile, lowBmi = false) {
  const p = profile || {};
  const raw = JSON.stringify([[...(filters || [])].map(String).sort(), p.allergies == null ? null : p.allergies, p.dietaryPreferences == null ? null : p.dietaryPreferences, !!lowBmi]);
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24);
}

function storedReview(settings, week, basis) {
  const hit = parseSettings(settings)[KEY];
  if (!hit || typeof hit !== 'object' || hit.week !== week || hit.basis !== basis) return null;
  if (!hit.review || typeof hit.review !== 'object' || Array.isArray(hit.review)) return null;
  return hit;
}

function anyStoredReview(settings) {
  const hit = parseSettings(settings)[KEY];
  return hit && typeof hit === 'object' && hit.review ? { week: hit.week, storedAt: hit.storedAt, review: hit.review, stats: hit.stats } : null;
}

/**
 * Keeps the first review stored for this week and basis. Returns { entry, kept } where kept is
 * false when another request stored one first, or null when it could not be stored.
 */
async function storeReview(pool, userId, entry) {
  const value = { ...entry, storedAt: new Date().toISOString() };
  try {
    const r = await pool.query(
      `UPDATE users SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object('${KEY}', $2::jsonb)
       WHERE id = $1 AND settings->>'aiDataConsent' = 'true'
         AND NOT (COALESCE(settings->'${KEY}'->>'week', '') = $3 AND COALESCE(settings->'${KEY}'->>'basis', '') = $4)
       RETURNING id`,
      [userId, JSON.stringify(value), value.week, value.basis]
    );
    if (r && r.rows && r.rows.length) return { entry: value, kept: true };
    const again = await pool.query('SELECT settings FROM users WHERE id = $1', [userId]);
    const winner = again && again.rows && again.rows[0] ? storedReview(again.rows[0].settings, value.week, value.basis) : null;
    return winner ? { entry: winner, kept: false } : null;
  } catch (err) {
    console.error('[weekly-review] store failed', err && err.code ? err.code : 'Error');
    return null;
  }
}

module.exports = { KEY, isoWeek, basisOf, storedReview, anyStoredReview, storeReview };
