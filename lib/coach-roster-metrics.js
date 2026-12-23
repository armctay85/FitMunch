'use strict';
/**
 * Pure roster metrics for GET /api/clients. No database access.
 * Days are Sydney calendar days (lib/review-window.js). A meal row's date is stored as
 * the customer's local date at T00:00:00Z, so sydneyDay() of it gives that same label.
 */
const { sydneyDay, sydneyDatesInclusive } = require('./review-window');
const { buildCoachingPrompts } = require('./coach-prompts');

const TOLERANCE = 0.1;
const TREND_BAND = 0.05;

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function posOrNull(v) {
  const n = Number(v);
  return v !== null && v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? n : null;
}

function dayLabel(raw) {
  const dt = raw instanceof Date ? raw : new Date(raw);
  return Number.isNaN(dt.getTime()) ? null : sydneyDay(dt);
}

/** Map of Sydney day label to { kcal, protein } totals. */
function totalsByDay(meals) {
  const out = new Map();
  for (const m of Array.isArray(meals) ? meals : []) {
    const key = m && dayLabel(m.date);
    if (!key) continue;
    const cur = out.get(key) || { kcal: 0, protein: 0 };
    cur.kcal += num(m.calories);
    cur.protein += num(m.protein);
    out.set(key, cur);
  }
  return out;
}

function prevDay(label) {
  const [y, m, d] = label.split('-').map(Number);
  return sydneyDay(new Date(Date.UTC(y, m - 1, d - 1, 3, 0, 0)));
}

function avg(days, labels, field) {
  const logged = labels.filter((l) => days.has(l));
  if (!logged.length) return null;
  return logged.reduce((s, l) => s + days.get(l)[field], 0) / logged.length;
}

/**
 * @param {Array<{date, calories, protein}>} meals  meal rows, ideally the last 14+ days
 * @param {{target_calories?, target_protein?}} [targets]
 * @param {Date} [now]
 * @param {Array<Date|string>} [streakDates]  extra logged dates of any age, used only for the streak
 */
function computeClientMetrics(meals, targets = {}, now = new Date(), streakDates = []) {
  const days = totalsByDay(meals);
  // The streak only needs which days were logged, so older days can arrive as bare dates.
  const loggedDays = new Set(days.keys());
  for (const raw of Array.isArray(streakDates) ? streakDates : []) {
    const k = raw && dayLabel(raw);
    if (k) loggedDays.add(k);
  }
  const window = sydneyDatesInclusive(now, 14);
  const last7 = window.slice(0, 7);
  const prev7 = window.slice(7, 14);
  const loggedLast7 = last7.filter((l) => days.has(l));

  const compliance_7d = Math.max(0, Math.min(100, Math.round((loggedLast7.length / 7) * 100)));

  // Same convention as the client side calcStreak, except an unlogged today does not
  // break a streak that ran up to yesterday.
  let cursor = last7[0];
  if (!loggedDays.has(cursor)) cursor = prevDay(cursor);
  let log_streak = 0;
  while (loggedDays.has(cursor)) { log_streak += 1; cursor = prevDay(cursor); }

  const target_calories = posOrNull(targets && targets.target_calories);
  const target_protein = posOrNull(targets && targets.target_protein);

  let macro_compliance_7d = null;
  if (target_calories && loggedLast7.length) {
    const ok = loggedLast7.filter((l) => Math.abs(days.get(l).kcal - target_calories) <= target_calories * TOLERANCE).length;
    macro_compliance_7d = Math.round((ok / loggedLast7.length) * 100);
  }

  const a7 = avg(days, last7, 'kcal');
  const aPrev = avg(days, prev7, 'kcal');
  const p7 = avg(days, last7, 'protein');
  let kcal_trend = null;
  if (a7 !== null && aPrev !== null) {
    const diff = a7 - aPrev;
    kcal_trend = aPrev > 0 && Math.abs(diff) / aPrev <= TREND_BAND ? 'flat' : diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat';
  }

  return {
    compliance_7d,
    log_streak,
    macro_compliance_7d,
    avg_kcal_7d: a7 === null ? null : Math.round(a7),
    avg_protein_7d: p7 === null ? null : Math.round(p7),
    target_calories,
    target_protein,
    kcal_trend,
  };
}

/** Group meal rows by user_id string. */
function groupByUser(rows) {
  const out = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const k = String(r.user_id);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(r);
  }
  return out;
}

/** Latest of the given dates (Date or string), or null. */
function latestDate(list) {
  let best = null;
  for (const raw of list) {
    if (raw === null || raw === undefined || raw === '') continue;
    const dt = raw instanceof Date ? raw : new Date(raw);
    if (!Number.isNaN(dt.getTime()) && (best === null || dt > best)) best = dt;
  }
  return best;
}

/**
 * Merge metrics and coaching prompts into client rows. mealRows and profileRows come from one
 * query each. A row without last_logged falls back to the latest logged date already held.
 */
function attachMetrics(clients, mealRows, profileRows, now = new Date(), dayRows = []) {
  const meals = groupByUser(mealRows);
  const dayDates = new Map([...groupByUser(dayRows)].map(([k, v]) => [k, v.map((r) => r.date)]));
  const profiles = new Map((Array.isArray(profileRows) ? profileRows : []).map((p) => [String(p.user_id), p]));
  return (clients || []).map((c) => {
    const key = String(c.id);
    const own = meals.get(key) || [];
    const days = dayDates.get(key) || [];
    const row = Object.assign({}, c, computeClientMetrics(own, profiles.get(key) || {}, now, days));
    if (row.last_logged === null || row.last_logged === undefined || row.last_logged === '') {
      row.last_logged = latestDate(days.concat(own.map((m) => m.date)));
    }
    row.coaching_prompts = buildCoachingPrompts(row, { now });
    return row;
  });
}

module.exports = { computeClientMetrics, attachMetrics, latestDate };
