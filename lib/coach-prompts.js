'use strict';
/**
 * Deterministic coaching prompts for a coach roster row (FM-30).
 * Pure: no AI, no network, no database. Uses only numbers already on the client row
 * (roster metrics plus last_logged). Never invents a target: a missing target skips its rule.
 * Returns at most 3 prompts of { code, message }.
 */
const { sydneyDay } = require('./review-window');

const MAX_PROMPTS = 3;
const PROTEIN_RATIO = 0.85;
const KCAL_RATIO = 0.75;
const LOW_COMPLIANCE_PCT = 50;
const STALE_DAYS = 2;

function posNum(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function numOrNull(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Sydney calendar label (YYYY-MM-DD) for a Date, ISO string or date-only string. Null if unreadable. */
function dayLabel(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'string') {
    const m = /^(\d{4}-\d{2}-\d{2})$/.exec(raw.trim());
    if (m) return m[1];
  }
  const dt = raw instanceof Date ? raw : new Date(raw);
  return Number.isNaN(dt.getTime()) ? null : sydneyDay(dt);
}

function wholeDaysBetween(fromLabel, toLabel) {
  const a = fromLabel.split('-').map(Number);
  const b = toLabel.split('-').map(Number);
  return Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 86400000);
}

/** Whole Sydney days from `last` to `now`, never negative. Null when `last` is unreadable. */
function daysSince(last, now = new Date()) {
  const from = dayLabel(last);
  const to = dayLabel(now instanceof Date ? now : new Date());
  if (!from || !to) return null;
  return Math.max(0, wholeDaysBetween(from, to));
}

function pick(...vals) {
  for (const v of vals) if (posNum(v) !== null) return posNum(v);
  return null;
}

function buildCoachingPrompts(client, { now } = {}) {
  if (!client || typeof client !== 'object') return [];
  const when = now instanceof Date ? now : new Date();
  const targets = client.targets && typeof client.targets === 'object' ? client.targets : {};
  const out = [];

  // Under protein target.
  const avgProtein = numOrNull(client.avg_protein_7d);
  const targetProtein = pick(targets.protein, client.target_protein, client.profile_protein_target);
  if (avgProtein !== null && targetProtein !== null && avgProtein < targetProtein * PROTEIN_RATIO) {
    out.push({
      code: 'under_protein',
      message: `Under protein target: avg ${Math.max(0, Math.round(avgProtein))}g vs ${Math.round(targetProtein)}g target (7d). Check meal protein anchors.`,
    });
  }

  // Skipping logs.
  const compliance = numOrNull(client.compliance_7d);
  const last = client.last_logged;
  const lastDays = daysSince(last, when);
  const hasLast = lastDays !== null;
  if (!hasLast) {
    out.push({ code: 'no_logs', message: 'No meal logs recorded yet. Check in on first log.' });
  } else if ((compliance !== null && compliance < LOW_COMPLIANCE_PCT) || lastDays >= STALE_DAYS) {
    const days = compliance === null ? null : Math.min(7, Math.max(0, Math.round((compliance * 7) / 100)));
    const logged = days === null ? 'few days' : `${days} of 7 days`;
    const age = lastDays === 0 ? 'logged today' : `last log ${lastDays}d ago`;
    out.push({
      code: 'skipping_logs',
      message: `Skipping logs: logged ${logged} (${age}). Quick check-in suggested.`,
    });
  }

  // Missing calories.
  const avgKcal = numOrNull(client.avg_kcal_7d);
  const targetKcal = pick(targets.calories, client.target_calories, client.profile_calorie_target);
  if (targetKcal !== null && avgKcal !== null && avgKcal < targetKcal * KCAL_RATIO) {
    out.push({
      code: 'low_calories',
      message: `Missing calories: avg ${Math.round(avgKcal)} kcal vs ${Math.round(targetKcal)} kcal target (7d). Confirm full-day logging.`,
    });
  } else if (avgKcal === null && Number(client.meals_7d) > 0) {
    out.push({ code: 'missing_calories', message: 'Missing calories: meals logged without calorie totals.' });
  }

  const seen = new Set();
  return out.filter((p) => (seen.has(p.code) ? false : seen.add(p.code))).slice(0, MAX_PROMPTS);
}

module.exports = { buildCoachingPrompts, daysSince, dayLabel, MAX_PROMPTS };
