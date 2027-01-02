'use strict';

/** Pure helpers for what Coach is told and how long it may answer. */

const { sydneyDay } = require('../lib/review-window');

const CHAT_TOKENS = 350;
const PLAN_TOKENS = 1200;

/** The latest weigh-ins, oldest first, each with its date. '' when there are none. */
function weighInLine(progress, count = 3) {
  const rows = (Array.isArray(progress) ? progress : [])
    .map((p, i) => ({ kg: Number(p && p.weight), at: p && p.date != null ? new Date(p.date).getTime() : NaN, i }))
    .filter((r) => Number.isFinite(r.kg) && r.kg > 0);
  if (!rows.length) return '';
  // Storage returns newest first, so that order breaks ties and covers missing dates.
  rows.sort((a, b) => (Number.isFinite(a.at) && Number.isFinite(b.at) && a.at !== b.at ? b.at - a.at : a.i - b.i));
  const latest = rows.slice(0, count).reverse();
  const points = latest.map((r) => (Number.isFinite(r.at) ? `${r.kg}kg on ${sydneyDay(new Date(r.at))}` : `${r.kg}kg`));
  let trend = '';
  if (latest.length > 1) {
    const change = Math.round((latest[latest.length - 1].kg - latest[0].kg) * 10) / 10;
    trend = change < 0 ? ` (down ${-change}kg)` : change > 0 ? ` (up ${change}kg)` : ' (no change)';
  }
  return `Recent weigh-ins, oldest to newest: ${points.join(' -> ')}${trend}`;
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function mealNames(meals) {
  const list = Array.isArray(meals) ? meals : isObj(meals) ? Object.values(meals) : [];
  const out = [];
  for (const m of list) {
    if (!isObj(m) || m.allergenWarning) continue;
    const name = m.name || m.title;
    if (name) out.push(name);
    else if (Array.isArray(m.foods)) {
      for (const f of m.foods) if (isObj(f) && !f.allergenWarning && (f.name || f.title)) out.push(f.name || f.title);
    }
  }
  return out.slice(0, 4);
}

/** Summary of a saved plan stored as { days }, a list of days, or a flat list of meals. */
function planSummary(name, meals) {
  const head = `Latest plan: ${String(name || 'meal plan').slice(0, 60)}`;
  let days = [];
  if (isObj(meals) && Array.isArray(meals.days)) days = meals.days;
  else if (Array.isArray(meals)) {
    if (!meals.some((d) => isObj(d) && d.meals && typeof d.meals === 'object')) {
      const flat = mealNames(meals);
      return flat.length ? `${head} (${flat.join('; ').slice(0, 200)})` : head;
    }
    days = meals;
  }
  const first = days[0] && days[0].meals ? mealNames(days[0].meals) : [];
  return `${head}${days.length ? `, ${days.length} days` : ''}${first.length ? ` (day 1: ${first.join('; ').slice(0, 200)})` : ''}`;
}

const SPAN = '(?:(?:[2-9]|[1-3]\\d|two|three|four|five|six|seven|ten|fourteen|few|several|couple of|multiple|multi)[ -]?(?:more |full |training |next )?days?|(?:a |the |this |next |one |full |whole |entire |my )*(?:week|fortnight)|weekly|week\'?s|multi[ -]?day|weekdays|monday (?:to|through|-) (?:friday|sunday))';
const THING = '(?:meal|meals|food|eating|diet|menu|menus|workout|workouts|training|exercise|gym|lifting|running|fitness|prep|split|nutrition|dinners?|lunch(?:es)?|breakfasts?|recipes)';
const PLAN = '(?:plan|plans|planner|program|programme|schedule|menu|routine|split|prep)';
const ASK = '(?:give|make|build|create|write|generate|design|draft|put together|come up with|suggest|show|need|want|get|can i have|could i have|can you|could you|help me|send|do|plan|map out|lay out|sort out|set up)';

const MULTI_DAY = [
  new RegExp(`\\b${SPAN}(?:'s|s| of| worth of)?(?: [a-z-]+){0,3} ${PLAN}\\b`),
  new RegExp(`\\b${PLAN}(?: [a-z'-]+){0,5} (?:for|over|across|covering)(?: the)?(?: next| coming| rest of the| following)? ${SPAN}\\b`),
  new RegExp(`\\b(?:plan|map out|lay out|prep|organise|organize)(?: out)?(?: [a-z'-]+){0,4} (?:for |over )?(?:the )?(?:next |coming |rest of the )?${SPAN}\\b`),
  new RegExp(`\\b${SPAN}(?:'s|s)? (?:of |worth of )(?:[a-z-]+ ){0,2}${THING}\\b`),
  new RegExp(`\\b${THING}(?: ideas)? for (?:the )?(?:next |coming |rest of the |whole |entire )?${SPAN}\\b`),
  new RegExp(`\\bwhat (?:should|can|do) i (?:eat|cook|train|do)(?: for| over)?(?: the)?(?: next| rest of the| this| coming)? ${SPAN}\\b`),
];
const LOOKING_BACK = /\b(?:last|past|previous) (?:week|few days|\d+ days)\b|\bhow (?:did|was|has)\b|\bi (?:followed|did|tried|finished|missed|skipped)\b/;

function asksMultiDayPlan(text) {
  const s = String(text || '').slice(0, 1000).toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
  if (!s || !MULTI_DAY.some((re) => re.test(s))) return false;
  if (LOOKING_BACK.test(s) && !/\b(?:give|make|build|create|write|generate|design) (?:me )?(?:a|an|another|my|new)\b/.test(s)) return false;
  return new RegExp(`\\b${ASK}\\b`).test(s) || s.split(' ').length <= 8 || /\bwhat (?:should|can|do) i\b/.test(s);
}

function chatMaxTokens(text) {
  return asksMultiDayPlan(text) ? PLAN_TOKENS : CHAT_TOKENS;
}

module.exports = { weighInLine, planSummary, asksMultiDayPlan, chatMaxTokens, CHAT_TOKENS, PLAN_TOKENS };
