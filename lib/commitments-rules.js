'use strict';

/**
 * Commitment programs: pure rules. No database, no clock reads (callers pass
 * "now" in epoch ms). See docs/streaks-a1-design.md and the Shared rules in
 * the v1.1 streaks spec.
 *
 * Days and weeks are local YYYY-MM-DD strings handled with calendar maths, so a
 * DST change can never move a week boundary. Instants are only used for "now"
 * and for week finalisation.
 */

const DEFAULT_TZ = 'Australia/Melbourne';
const MS_DAY = 86400000;
const MIN_DURATION_MIN = 10;
const MAX_DURATION_MIN = 600; // sanity cap, not in the spec
const LOG_WINDOW_DAYS = 6; // today and the previous 6 days
const BLOCK_WEEKS = 4;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{8,128}$/;
const TZ_RE = /^(UTC|[A-Za-z]+(?:_[A-Za-z]+)*(?:\/[A-Za-z0-9_+-]+){1,2})$/;

// ---------- date strings ----------

function parseDate(s) {
  if (typeof s !== 'string') return null;
  const m = DATE_RE.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return { y, mo, d, t };
}

function fmtUtc(t) {
  return new Date(t).toISOString().slice(0, 10);
}

function addDays(s, n) {
  const p = parseDate(s);
  if (!p) throw new Error('bad date: ' + s);
  return fmtUtc(p.t + n * MS_DAY);
}

/** 0 = Monday ... 6 = Sunday. */
function dayIndex(s) {
  const p = parseDate(s);
  if (!p) throw new Error('bad date: ' + s);
  return (new Date(p.t).getUTCDay() + 6) % 7;
}

function weekStartOf(s) {
  return addDays(s, -dayIndex(s));
}

/** The Monday after the week containing s (s itself is not skipped when it is a Monday). */
function nextMonday(s) {
  return addDays(weekStartOf(s), 7);
}

function daysBetween(a, b) {
  return Math.round((parseDate(b).t - parseDate(a).t) / MS_DAY);
}

// ---------- time zones ----------

function validTimeZone(tz) {
  if (typeof tz !== 'string' || tz.length > 64 || !TZ_RE.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-AU', { timeZone: tz });
    return true;
  } catch (_) {
    return false;
  }
}

const _dtf = new Map();
function dtf(tz) {
  let f = _dtf.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    _dtf.set(tz, f);
  }
  return f;
}

function wallParts(ms, tz) {
  const o = {};
  for (const p of dtf(tz).formatToParts(new Date(ms))) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return o;
}

/** Local YYYY-MM-DD at an instant. */
function localDate(ms, tz) {
  const w = wallParts(ms, tz);
  return fmtUtc(Date.UTC(w.year, w.month - 1, w.day));
}

function offsetMs(ms, tz) {
  const w = wallParts(ms, tz);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(ms / 1000) * 1000;
}

/** The instant a local date starts (00:00 wall clock) in tz. */
function zonedMidnightMs(dateStr, tz) {
  const p = parseDate(dateStr);
  if (!p) throw new Error('bad date: ' + dateStr);
  const guess = p.t;
  const o1 = offsetMs(guess, tz);
  let t = guess - o1;
  const o2 = offsetMs(t, tz);
  if (o2 !== o1) t = guess - o2;
  return t;
}

/** Instant the week (Monday date) ends: next Monday 00:00 local. */
function weekEndMs(weekStart, tz) {
  return zonedMidnightMs(addDays(weekStart, 7), tz);
}

/** Weeks close 48 hours after Sunday ends: local Wednesday 00:00. */
function finalisationMs(weekStart, tz) {
  return zonedMidnightMs(addDays(weekStart, 9), tz);
}

// ---------- validation ----------

function fail(code, error) {
  return { ok: false, code, error };
}

function isPlainObject(b) {
  return !!b && typeof b === 'object' && !Array.isArray(b);
}

function validateCreate(body) {
  const b = body === undefined || body === null ? {} : body;
  if (!isPlainObject(b)) return fail('invalid_body', 'Send a JSON object.');
  let n = 3;
  if (b.sessionsPerWeek !== undefined) {
    n = b.sessionsPerWeek;
    if (!Number.isInteger(n) || n < 1 || n > 7) return fail('invalid_sessions_per_week', 'Sessions a week must be a whole number from 1 to 7.');
  }
  const len = b.lengthWeeks;
  if (len !== 4 && len !== 12) return fail('invalid_length', 'Program length must be 4 or 12 weeks.');
  let start = 'next_monday';
  if (b.start !== undefined) {
    start = b.start;
    if (start !== 'next_monday' && start !== 'today') return fail('invalid_start', 'Start must be next_monday or today.');
  }
  let timezone = DEFAULT_TZ;
  if (b.timezone !== undefined) {
    if (!validTimeZone(b.timezone)) return fail('invalid_timezone', 'Time zone must be an IANA name such as Australia/Melbourne.');
    timezone = b.timezone;
  }
  return { ok: true, value: { sessionsPerWeek: n, lengthWeeks: len, start, timezone } };
}

/** Exactly one action per PATCH. */
function validatePatch(body) {
  if (!isPlainObject(body)) return fail('invalid_body', 'Send a JSON object.');
  const keys = Object.keys(body);
  if (keys.length !== 1) return fail('invalid_patch', 'Send exactly one of sessionsPerWeek, pause or cancelPause.');
  const k = keys[0];
  if (k === 'sessionsPerWeek') {
    const n = body.sessionsPerWeek;
    if (!Number.isInteger(n) || n < 1 || n > 7) return fail('invalid_sessions_per_week', 'Sessions a week must be a whole number from 1 to 7.');
    return { ok: true, value: { action: 'target', sessionsPerWeek: n } };
  }
  if (k === 'cancelPause') {
    if (body.cancelPause !== true) return fail('invalid_patch', 'cancelPause must be true.');
    return { ok: true, value: { action: 'cancelPause' } };
  }
  if (k === 'pause') {
    const p = body.pause;
    if (!isPlainObject(p)) return fail('invalid_pause', 'pause must be an object with weeks 1 or 2.');
    if (Object.keys(p).some((x) => x !== 'weeks' && x !== 'startWeek')) return fail('invalid_pause', 'pause accepts only weeks and startWeek.');
    if (p.weeks !== 1 && p.weeks !== 2) return fail('invalid_pause', 'A pause is 1 or 2 weeks.');
    let startWeek = null;
    if (p.startWeek !== undefined && p.startWeek !== null) {
      if (!parseDate(p.startWeek) || dayIndex(p.startWeek) !== 0) return fail('invalid_pause', 'startWeek must be a Monday as YYYY-MM-DD.');
      startWeek = p.startWeek;
    }
    return { ok: true, value: { action: 'pause', weeks: p.weeks, startWeek } };
  }
  return fail('invalid_patch', 'Send exactly one of sessionsPerWeek, pause or cancelPause.');
}

function cleanActivityType(v) {
  if (typeof v !== 'string') return null;
  const t = v.replace(/[<>`]/g, '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length < 1 || t.length > 40) return null;
  return t;
}

function validateIdempotencyKey(h) {
  if (typeof h !== 'string' || !IDEMPOTENCY_KEY_RE.test(h)) return null;
  return h;
}

function validateSessionBody(body) {
  if (!isPlainObject(body)) return fail('invalid_body', 'Send a JSON object.');
  if (!parseDate(body.date)) return fail('invalid_date', 'Date must be YYYY-MM-DD.');
  const activityType = cleanActivityType(body.activityType);
  if (!activityType) return fail('invalid_activity_type', 'Activity type must be 1 to 40 characters.');
  const d = body.durationMin;
  if (!Number.isInteger(d)) return fail('invalid_duration', 'Duration must be a whole number of minutes.');
  if (d < MIN_DURATION_MIN) return fail('duration_too_short', 'A session needs at least ' + MIN_DURATION_MIN + ' active minutes.');
  if (d > MAX_DURATION_MIN) return fail('duration_too_long', 'Duration can be at most ' + MAX_DURATION_MIN + ' minutes.');
  return { ok: true, value: { date: body.date, activityType, durationMin: d } };
}

// ---------- program shape ----------

/** First local date a program accepts sessions on. */
function firstDate(program) {
  return program.warmUpStart || program.startWeek;
}

/** Monday after the program's last week row. */
function endMonday(weeks) {
  return addDays(weeks[weeks.length - 1].weekStart, 7);
}

/** Start dates for a new program, given today's local date. */
function planStart(start, today) {
  const dow = dayIndex(today);
  if (dow === 0) return { startWeek: today, warmUpStart: null };
  const next = nextMonday(today);
  if (start === 'today') return { startWeek: next, warmUpStart: today };
  return { startWeek: next, warmUpStart: null };
}

/** The consecutive Mondays for a new program. */
function weekStarts(startWeek, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(addDays(startWeek, 7 * i));
  return out;
}

// ---------- evaluation ----------

/**
 * Evaluate one program.
 *
 * @param {object} a
 * @param {Array<{weekStart:string,targetN:number,paused:boolean}>} a.weeks  ordered, consecutive Mondays
 * @param {Array<{localDate:string,isPrimary:boolean}>} a.sessions  active (not deleted) sessions
 * @param {number} a.nowMs  evaluation instant (for an ended program, its ended_at)
 * @param {string} a.timezone
 * @param {number} [a.carryIn]  streak carried from the previous program
 * @param {string|null} [a.stopAt]  ended programs: first week start that was not lived (the week it ended in)
 * @returns {{weeks:Array, current:number, best:number, block:number|null,
 *            graceUsedInBlock:boolean, finished:boolean, keptWeeks:number,
 *            graceWeeks:number, missedWeeks:number, sessions:number, fullProgram:boolean}}
 */
function evaluateProgram({ weeks, sessions, nowMs, timezone, carryIn = 0, stopAt = null }) {
  const today = localDate(nowMs, timezone);
  const counts = new Map();
  for (const s of sessions) {
    if (!s.isPrimary) continue;
    const ws = weekStartOf(s.localDate);
    counts.set(ws, (counts.get(ws) || 0) + 1);
  }
  const extras = new Map();
  for (const s of sessions) {
    if (s.isPrimary) continue;
    const ws = weekStartOf(s.localDate);
    extras.set(ws, (extras.get(ws) || 0) + 1);
  }

  let streak = Math.max(0, carryIn | 0);
  let best = streak;
  const graceUsed = {};
  let idx = 0; // counted (non-paused) index
  let kept = 0;
  let graceWeeks = 0;
  let missed = 0;
  let totalSessions = 0;
  let unresolved = 0;
  let lastBlockSeen = null;
  const out = [];

  for (const w of weeks) {
    const counted = counts.get(w.weekStart) || 0;
    const row = {
      weekStart: w.weekStart,
      targetN: w.targetN,
      state: 'open',
      countedSessions: counted,
      extraSessions: extras.get(w.weekStart) || 0,
      finalisedAt: null,
      block: null,
      provisional: false,
      current: weekStartOf(today) === w.weekStart,
    };
    const finalAt = finalisationMs(w.weekStart, timezone);
    const notLived = stopAt !== null && w.weekStart >= stopAt;
    if (nowMs >= finalAt && !notLived) row.finalisedAt = finalAt;

    if (w.paused) {
      row.state = 'paused';
      out.push(row);
      continue;
    }

    const block = Math.floor(idx / BLOCK_WEEKS) + 1;
    row.block = block;
    idx += 1;
    totalSessions += counted;

    if (counted >= w.targetN) {
      row.state = 'kept';
      streak += 1;
      if (streak > best) best = streak;
      kept += 1;
    } else if (nowMs >= finalAt && !notLived) {
      if (streak > 0 && !graceUsed[block]) {
        row.state = 'grace';
        graceUsed[block] = true;
        graceWeeks += 1;
      } else {
        row.state = 'missed';
        streak = 0;
        missed += 1;
      }
    } else {
      // The current week, or one that ended under 48 hours ago: undecided, breaks nothing.
      row.state = 'open';
      row.provisional = !notLived && nowMs >= weekEndMs(w.weekStart, timezone);
      unresolved += 1;
    }
    if (w.weekStart <= today || lastBlockSeen === null) lastBlockSeen = block;
    out.push(row);
  }

  const countedWeeks = out.filter((r) => r.state !== 'paused');
  const finished = unresolved === 0 && countedWeeks.length > 0;
  return {
    weeks: out,
    current: streak,
    best,
    block: lastBlockSeen,
    graceUsedInBlock: lastBlockSeen ? !!graceUsed[lastBlockSeen] : false,
    finished,
    keptWeeks: kept,
    graceWeeks,
    missedWeeks: missed,
    sessions: totalSessions,
    fullProgram: finished && kept === countedWeeks.length,
  };
}

/**
 * Status a program should have at nowMs. Ended stays ended.
 */
function statusFor(program, weeks, nowMs) {
  if (program.status === 'ended') return 'ended';
  const today = localDate(nowMs, program.timezone);
  if (today >= endMonday(weeks)) return 'completed';
  if (program.warmUpStart || today >= program.startWeek) return 'active';
  return 'upcoming';
}

/**
 * Evaluate all of a user's programs in order and apply continuity.
 *
 * @param {Array<{program:object,weeks:Array,sessions:Array}>} items  ordered by startWeek, then created
 * @param {number} nowMs
 * @returns {{items:Array, current:number, best:number}}
 */
function evaluateUser(items, nowMs) {
  let prev = null; // { program, weeks, ev }
  let best = 0;
  const out = [];
  for (const it of items) {
    const p = it.program;
    // An ended program: weeks before the one it ended in are judged normally; that week
    // and later ones were never lived, so they are neither kept-by-time nor missed.
    const stopAt = p.status === 'ended' && p.endedAtMs ? weekStartOf(localDate(p.endedAtMs, p.timezone)) : null;
    let carry = 0;
    if (prev && prev.program.status === 'completed' && endMonday(prev.weeks) === p.startWeek) carry = prev.ev.current;
    const ev = evaluateProgram({
      weeks: it.weeks.map((w) => ({ weekStart: w.weekStart, targetN: w.targetN, paused: w.paused })),
      sessions: it.sessions,
      nowMs,
      timezone: p.timezone,
      carryIn: carry,
      stopAt,
    });
    best = Math.max(best, ev.best);
    out.push({ ...it, ev, carryIn: carry });
    prev = { program: p, weeks: it.weeks, ev };
  }

  let current = 0;
  const last = out[out.length - 1];
  if (last) {
    const p = last.program;
    if (p.status === 'ended') current = 0;
    else if (p.status === 'completed') {
      // Only the Monday right after the last week can continue it (continuity rule).
      const today = localDate(nowMs, p.timezone);
      current = today <= endMonday(last.weeks) ? last.ev.current : 0;
    } else current = last.ev.current;
  }
  return { items: out, current, best };
}

module.exports = {
  DEFAULT_TZ, MIN_DURATION_MIN, MAX_DURATION_MIN, LOG_WINDOW_DAYS, BLOCK_WEEKS,
  parseDate, addDays, dayIndex, weekStartOf, nextMonday, daysBetween,
  validTimeZone, localDate, zonedMidnightMs, weekEndMs, finalisationMs,
  validateCreate, validatePatch, validateSessionBody, validateIdempotencyKey, cleanActivityType,
  firstDate, endMonday, planStart, weekStarts,
  evaluateProgram, evaluateUser, statusFor,
};
