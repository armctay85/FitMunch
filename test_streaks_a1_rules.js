'use strict';

/**
 * Streaks A1: pure rules (no database). Week maths in Australia/Melbourne,
 * DST, grace, finalisation, program end, 12-week completion, continuity,
 * validation.
 */
const R = require('./lib/commitments-rules');

const TZ = 'Australia/Melbourne';
const H = 3600000;
const mel = (date, hh = 12) => R.zonedMidnightMs(date, TZ) + hh * H; // not for DST-change days

function mkWeeks(startWeek, counts, target = 3, pausedIdx = []) {
  return counts.map((_, i) => ({ weekStart: R.addDays(startWeek, 7 * i), targetN: target, paused: pausedIdx.includes(i) }));
}
function mkSessions(startWeek, counts) {
  const out = [];
  counts.forEach((c, i) => {
    for (let d = 0; d < c; d++) out.push({ localDate: R.addDays(startWeek, 7 * i + d), isPrimary: true });
  });
  return out;
}
function run(counts, { start = '2026-11-02', target = 3, nowMs, paused = [], carryIn = 0 } = {}) {
  const weeks = mkWeeks(start, counts, target, paused);
  const end = R.endMonday(weeks);
  return R.evaluateProgram({
    weeks, sessions: mkSessions(start, counts), timezone: TZ, carryIn,
    nowMs: nowMs === undefined ? mel(R.addDays(end, 10)) : nowMs,
  });
}
const states = (ev) => ev.weeks.map((w) => w.state);

describe('date helpers', () => {
  test('week starts on Monday', () => {
    expect(R.weekStartOf('2026-11-08')).toBe('2026-11-02'); // Sunday
    expect(R.weekStartOf('2026-11-02')).toBe('2026-11-02'); // Monday
    expect(R.weekStartOf('2026-11-04')).toBe('2026-11-02');
    expect(R.nextMonday('2026-11-02')).toBe('2026-11-09');
    expect(R.nextMonday('2026-11-08')).toBe('2026-11-09');
  });
  test('strict date parsing', () => {
    expect(R.parseDate('2026-02-30')).toBeNull();
    expect(R.parseDate('2026-2-3')).toBeNull();
    expect(R.parseDate(20260203)).toBeNull();
    expect(R.parseDate('2028-02-29')).not.toBeNull();
    expect(R.addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
  test('time zone names', () => {
    expect(R.validTimeZone('Australia/Melbourne')).toBe(true);
    expect(R.validTimeZone('UTC')).toBe(true);
    expect(R.validTimeZone('America/Argentina/Buenos_Aires')).toBe(true);
    expect(R.validTimeZone('+10:00')).toBe(false);
    expect(R.validTimeZone('Not/AZone')).toBe(false);
    expect(R.validTimeZone('x'.repeat(80))).toBe(false);
    expect(R.validTimeZone(5)).toBe(false);
  });
});

describe('week boundaries across DST (Australia/Melbourne)', () => {
  test('spring forward Sun 4 Oct 2026: Sunday 23:30 is still the old week, Monday 00:30 the new one', () => {
    const sunLate = Date.parse('2026-10-04T12:30:00Z'); // 23:30 AEDT Sunday
    const monEarly = Date.parse('2026-10-04T13:30:00Z'); // 00:30 AEDT Monday
    expect(R.localDate(sunLate, TZ)).toBe('2026-10-04');
    expect(R.localDate(monEarly, TZ)).toBe('2026-10-05');
    expect(R.weekStartOf(R.localDate(sunLate, TZ))).toBe('2026-09-28');
    expect(R.weekStartOf(R.localDate(monEarly, TZ))).toBe('2026-10-05');
  });
  test('fall back Sun 5 Apr 2026: boundaries stay on local midnight', () => {
    expect(R.localDate(Date.parse('2026-04-05T13:59:00Z'), TZ)).toBe('2026-04-05');
    expect(R.localDate(Date.parse('2026-04-05T14:00:00Z'), TZ)).toBe('2026-04-06');
  });
  test('the week containing the change is 167 hours (spring) or 169 hours (autumn) long', () => {
    expect((R.weekEndMs('2026-09-28', TZ) - R.zonedMidnightMs('2026-09-28', TZ)) / H).toBe(167);
    expect((R.weekEndMs('2026-03-30', TZ) - R.zonedMidnightMs('2026-03-30', TZ)) / H).toBe(169);
    expect((R.weekEndMs('2026-11-02', TZ) - R.zonedMidnightMs('2026-11-02', TZ)) / H).toBe(168);
  });
  test('midnight instants', () => {
    expect(new Date(R.zonedMidnightMs('2026-10-05', TZ)).toISOString()).toBe('2026-10-04T13:00:00.000Z');
    expect(new Date(R.zonedMidnightMs('2026-04-06', TZ)).toISOString()).toBe('2026-04-05T14:00:00.000Z');
    expect(new Date(R.zonedMidnightMs('2026-07-01', TZ)).toISOString()).toBe('2026-06-30T14:00:00.000Z');
  });
  test('finalisation is local Wednesday 00:00, 48 hours after Sunday ends', () => {
    expect(new Date(R.finalisationMs('2026-09-28', TZ)).toISOString()).toBe('2026-10-06T13:00:00.000Z');
    expect(new Date(R.finalisationMs('2026-03-30', TZ)).toISOString()).toBe('2026-04-07T14:00:00.000Z');
    expect(R.finalisationMs('2026-11-02', TZ) - R.weekEndMs('2026-11-02', TZ)).toBe(48 * H);
  });
  test('a week across spring forward finalises exactly at Wednesday 00:00 local', () => {
    const start = '2026-09-28';
    const counts = [1]; // target 3, one session: a miss once final
    const weeks = mkWeeks(start, counts, 3);
    const sessions = mkSessions(start, counts);
    const before = R.evaluateProgram({ weeks, sessions, timezone: TZ, nowMs: Date.parse('2026-10-06T12:59:00Z'), carryIn: 2 });
    const after = R.evaluateProgram({ weeks, sessions, timezone: TZ, nowMs: Date.parse('2026-10-06T13:00:00Z'), carryIn: 2 });
    expect(before.weeks[0].state).toBe('open');
    expect(before.weeks[0].provisional).toBe(true);
    expect(after.weeks[0].state).toBe('grace');
  });
  test('a session on the DST Sunday counts in the week that ends that night', () => {
    const start = '2026-09-28';
    const lastDay = R.localDate(Date.parse('2026-10-04T12:30:00Z'), TZ);
    const ev = R.evaluateProgram({
      weeks: mkWeeks(start, [0], 1), timezone: TZ, nowMs: Date.parse('2026-10-05T01:00:00Z'),
      sessions: [{ localDate: lastDay, isPrimary: true }],
    });
    expect(ev.weeks[0].countedSessions).toBe(1);
    expect(ev.weeks[0].state).toBe('kept');
  });
});

describe('kept weeks and the unfinished week', () => {
  test('streak rises as soon as the week reaches N', () => {
    const start = '2026-11-02';
    const ev = run([3], { nowMs: mel('2026-11-04') }); // Wednesday of the week
    expect(ev.weeks[0].state).toBe('kept');
    expect(ev.current).toBe(1);
  });
  test('the current unfinished week never breaks the streak', () => {
    const ev = run([3, 3, 1], { nowMs: mel('2026-11-18') }); // Wed of week 3
    expect(states(ev)).toEqual(['kept', 'kept', 'open']);
    expect(ev.current).toBe(2);
    expect(ev.weeks[2].provisional).toBe(false);
  });
  test('a week that ended under 48 hours ago is undecided and flagged', () => {
    const ev = run([3, 3, 1], { nowMs: mel('2026-11-23', 10) }); // Monday after week 3
    expect(states(ev)).toEqual(['kept', 'kept', 'open']);
    expect(ev.weeks[2].provisional).toBe(true);
    expect(ev.current).toBe(2);
    const later = run([3, 3, 1], { nowMs: mel('2026-11-25', 1) }); // Wednesday
    expect(states(later)).toEqual(['kept', 'kept', 'grace']);
  });
  test('a later week can be kept while the one before is still undecided', () => {
    const ev = run([3, 1, 3], { nowMs: mel('2026-11-17') }); // week 2 ended Mon 16 (final Wed 18), week 3 reached N
    expect(states(ev)).toEqual(['kept', 'open', 'kept']);
    expect(ev.current).toBe(2);
  });
  test('extra sessions on the same day never count', () => {
    const weeks = mkWeeks('2026-11-02', [0], 3);
    const sessions = [
      { localDate: '2026-11-02', isPrimary: true }, { localDate: '2026-11-02', isPrimary: false },
      { localDate: '2026-11-02', isPrimary: false },
    ];
    const ev = R.evaluateProgram({ weeks, sessions, timezone: TZ, nowMs: mel('2026-11-12') });
    expect(ev.weeks[0].countedSessions).toBe(1);
    expect(ev.weeks[0].extraSessions).toBe(2);
    expect(ev.weeks[0].state).toBe('missed');
  });
});

describe('grace', () => {
  test('spec done check: 3,3,1,3 at N=3 ends on 3 with one grace used', () => {
    const ev = run([3, 3, 1, 3]);
    expect(states(ev)).toEqual(['kept', 'kept', 'grace', 'kept']);
    expect(ev.current).toBe(3);
    expect(ev.best).toBe(3);
    expect(ev.graceWeeks).toBe(1);
    expect(ev.fullProgram).toBe(false);
    expect(ev.finished).toBe(true);
  });
  test('a second miss in the same block resets to zero, best is kept', () => {
    const ev = run([3, 3, 1, 1]);
    expect(states(ev)).toEqual(['kept', 'kept', 'grace', 'missed']);
    expect(ev.current).toBe(0);
    expect(ev.best).toBe(2);
  });
  test('grace keeps the streak without adding a week', () => {
    const ev = run([3, 3, 3, 0, 3]); // 5 weeks: week 4 miss is grace (block 1), then block 2
    expect(states(ev)).toEqual(['kept', 'kept', 'kept', 'grace', 'kept']);
    expect(ev.current).toBe(4);
  });
  test('grace renews for each 4-week block (reuse)', () => {
    const ev = run([3, 3, 1, 3, 1, 3, 3, 3]);
    expect(states(ev)).toEqual(['kept', 'kept', 'grace', 'kept', 'grace', 'kept', 'kept', 'kept']);
    expect(ev.current).toBe(6);
    expect(ev.graceWeeks).toBe(2);
  });
  test('unused grace does not carry into the next block', () => {
    const ev = run([3, 3, 3, 3, 1, 1]);
    expect(states(ev)).toEqual(['kept', 'kept', 'kept', 'kept', 'grace', 'missed']);
    expect(ev.current).toBe(0);
    expect(ev.best).toBe(4);
  });
  test('a miss when no streak is active is a plain miss and does not spend grace', () => {
    const ev = run([1, 3, 3, 1]);
    expect(states(ev)).toEqual(['missed', 'kept', 'kept', 'grace']);
    expect(ev.current).toBe(2);
    const two = run([1, 3, 1, 1]);
    expect(states(two)).toEqual(['missed', 'kept', 'grace', 'missed']);
    expect(two.current).toBe(0);
  });
  test('misses in different blocks each get their own grace (12 weeks, wk4 and wk5)', () => {
    const counts = [3, 3, 3, 1, 1, 3, 3, 3, 3, 3, 3, 3];
    const ev = run(counts);
    expect(states(ev).slice(3, 5)).toEqual(['grace', 'grace']);
    expect(ev.current).toBe(10);
    // wk3 and wk4 in the same block reset
    const reset = run([3, 3, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3]);
    expect(states(reset).slice(2, 4)).toEqual(['grace', 'missed']);
    expect(reset.current).toBe(8); // weeks 5 to 12 rebuild from zero
    expect(reset.best).toBe(8);
  });
  test('carry-in streak lets the first miss use grace', () => {
    const ev = run([1, 3, 3, 3], { carryIn: 5 });
    expect(states(ev)).toEqual(['grace', 'kept', 'kept', 'kept']);
    expect(ev.current).toBe(8);
    expect(ev.best).toBe(8);
  });
});

describe('pause', () => {
  test('paused weeks change no streak, use no grace and are skipped in blocks', () => {
    const ev = run([3, 3, 3, 0, 3, 3], { paused: [3] });
    expect(states(ev)).toEqual(['kept', 'kept', 'kept', 'paused', 'kept', 'kept']);
    expect(ev.weeks.map((w) => w.block)).toEqual([1, 1, 1, null, 1, 2]);
    expect(ev.current).toBe(5);
    expect(ev.graceWeeks).toBe(0);
    expect(ev.keptWeeks).toBe(5);
  });
  test('pause between a kept week and a miss leaves the grace for the miss', () => {
    const ev = run([3, 0, 0, 3], { paused: [1] });
    expect(states(ev)).toEqual(['kept', 'paused', 'grace', 'kept']);
    expect(ev.current).toBe(2);
  });
});

describe('completion', () => {
  test('12 weeks all kept: full program, streak 12', () => {
    const ev = run(Array(12).fill(3));
    expect(ev.finished).toBe(true);
    expect(ev.fullProgram).toBe(true);
    expect(ev.keptWeeks).toBe(12);
    expect(ev.current).toBe(12);
    expect(ev.best).toBe(12);
    expect(ev.weeks.map((w) => w.block)).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]);
  });
  test('12 weeks with one grace: finished but not a full program', () => {
    const ev = run([3, 3, 3, 3, 3, 3, 1, 3, 3, 3, 3, 3]);
    expect(ev.finished).toBe(true);
    expect(ev.fullProgram).toBe(false);
    expect(ev.graceWeeks).toBe(1);
    expect(ev.current).toBe(11);
  });
  test('12 weeks, one pause: 12 non-paused weeks are needed (13 rows)', () => {
    const counts = [3, 3, 3, 0, 3, 3, 3, 3, 3, 3, 3, 3, 3];
    const ev = run(counts, { paused: [3] });
    expect(ev.keptWeeks).toBe(12);
    expect(ev.fullProgram).toBe(true);
  });
  test('not finished while the last week is open', () => {
    const ev = run([3, 3, 3, 1], { nowMs: mel('2026-11-26') });
    expect(ev.finished).toBe(false);
    expect(ev.fullProgram).toBe(false);
  });
  test('a 4-week program with a missed week at streak 0 is finished, not full', () => {
    const ev = run([1, 3, 3, 3]);
    expect(ev.finished).toBe(true);
    expect(ev.fullProgram).toBe(false);
    expect(ev.missedWeeks).toBe(1);
  });
});

describe('status', () => {
  const weeks = [{ weekStart: '2026-11-02' }, { weekStart: '2026-11-09' }];
  const p = (o) => ({ status: 'upcoming', timezone: TZ, startWeek: '2026-11-02', warmUpStart: null, ...o });
  test('upcoming, active and completed flip at local Monday midnight', () => {
    expect(R.statusFor(p(), weeks, Date.parse('2026-11-01T12:59:00Z'))).toBe('upcoming'); // Sun 23:59 AEDT
    expect(R.statusFor(p(), weeks, Date.parse('2026-11-01T13:00:00Z'))).toBe('active');
    expect(R.statusFor(p({ status: 'active' }), weeks, Date.parse('2026-11-15T12:59:00Z'))).toBe('active');
    expect(R.statusFor(p({ status: 'active' }), weeks, Date.parse('2026-11-15T13:00:00Z'))).toBe('completed');
  });
  test('a warm-up makes the program active before its first counted week', () => {
    expect(R.statusFor(p({ warmUpStart: '2026-10-29' }), weeks, mel('2026-10-29'))).toBe('active');
  });
  test('ended stays ended', () => {
    expect(R.statusFor(p({ status: 'ended' }), weeks, mel('2027-01-01'))).toBe('ended');
  });
});

describe('across programs: ending early and continuity', () => {
  function item(status, start, counts, extra = {}) {
    const weeks = mkWeeks(start, counts, 3).map((w) => ({ ...w }));
    return {
      program: { status, timezone: TZ, startWeek: start, endedAtMs: null, ...extra },
      weeks, sessions: mkSessions(start, counts),
    };
  }
  test('ending early: current streak is 0, best is kept, nothing carries on', () => {
    const endedAt = mel('2026-11-18');
    const a = item('ended', '2026-11-02', [3, 3, 1, 0], { endedAtMs: endedAt });
    const b = item('active', '2026-11-30', [3, 0, 0, 0]);
    const only = R.evaluateUser([a], mel('2026-11-19'));
    expect(only.current).toBe(0);
    expect(only.best).toBe(2); // weeks 1 and 2 kept, week 3 still open when it ended
    const both = R.evaluateUser([a, b], mel('2026-12-02'));
    expect(both.items[1].carryIn).toBe(0);
    expect(both.current).toBe(1); // b starts from zero, week 1 kept
  });
  test('evaluation stops at the end time', () => {
    const a = item('ended', '2026-11-02', [3, 0, 0, 0], { endedAtMs: mel('2026-11-10') });
    const r = R.evaluateUser([a], mel('2027-03-01'));
    expect(r.items[0].ev.weeks[1].state).toBe('open'); // later weeks were never lived
    expect(r.items[0].ev.missedWeeks).toBe(0);
  });
  test('weeks finished before the end are still settled afterwards; the week it ended in is not a miss', () => {
    // ended Monday 23 Nov 10:00, so week 3 (16-22 Nov) was lived and week 4 (23 Nov) was not
    const a = item('ended', '2026-11-02', [3, 3, 1, 0], { endedAtMs: mel('2026-11-23', 10) });
    const soon = R.evaluateUser([a], mel('2026-11-23', 11)); // week 3 not final yet
    expect(soon.items[0].ev.weeks.map((w) => w.state)).toEqual(['kept', 'kept', 'open', 'open']);
    const later = R.evaluateUser([a], mel('2026-12-20'));
    expect(later.items[0].ev.weeks.map((w) => w.state)).toEqual(['kept', 'kept', 'grace', 'open']);
    expect(later.items[0].ev.weeks[3]).toMatchObject({ provisional: false, finalisedAt: null });
    expect(later.items[0].ev.missedWeeks).toBe(0);
    expect(later.items[0].ev.finished).toBe(false);
    expect(later.current).toBe(0);
    expect(later.best).toBe(2);
  });
  test('the Monday right after a completed program carries the streak', () => {
    const a = item('completed', '2026-11-02', [3, 3, 3, 3]);
    const b = item('active', '2026-11-30', [3, 1, 1, 1]);
    const r = R.evaluateUser([a, b], mel('2026-12-02'));
    expect(r.items[1].carryIn).toBe(4);
    expect(r.items[1].ev.current).toBe(5);
    expect(r.current).toBe(5);
    expect(r.best).toBe(5);
  });
  test('a one-week gap resets, best stays', () => {
    const a = item('completed', '2026-11-02', [3, 3, 3, 3]);
    const b = item('active', '2026-12-07', [3, 0, 0, 0]);
    const r = R.evaluateUser([a, b], mel('2026-12-09'));
    expect(r.items[1].carryIn).toBe(0);
    expect(r.current).toBe(1);
    expect(r.best).toBe(4);
  });
  test('a completed program only shows its streak up to the Monday that can continue it', () => {
    const a = item('completed', '2026-11-02', [3, 3, 3, 3]);
    expect(R.evaluateUser([a], mel('2026-11-29')).current).toBe(4); // Sunday
    expect(R.evaluateUser([a], mel('2026-11-30')).current).toBe(4); // the continuing Monday
    expect(R.evaluateUser([a], mel('2026-12-01')).current).toBe(0);
    expect(R.evaluateUser([a], mel('2026-12-01')).best).toBe(4);
  });
  test('no programs', () => {
    expect(R.evaluateUser([], Date.now())).toEqual({ items: [], current: 0, best: 0 });
  });
});

describe('planStart', () => {
  test('Monday starts today either way', () => {
    expect(R.planStart('next_monday', '2026-11-02')).toEqual({ startWeek: '2026-11-02', warmUpStart: null });
    expect(R.planStart('today', '2026-11-02')).toEqual({ startWeek: '2026-11-02', warmUpStart: null });
  });
  test('midweek: next Monday, or today with a warm-up through Sunday', () => {
    expect(R.planStart('next_monday', '2026-11-04')).toEqual({ startWeek: '2026-11-09', warmUpStart: null });
    expect(R.planStart('today', '2026-11-04')).toEqual({ startWeek: '2026-11-09', warmUpStart: '2026-11-04' });
    expect(R.planStart('today', '2026-11-08')).toEqual({ startWeek: '2026-11-09', warmUpStart: '2026-11-08' });
  });
});

describe('validation', () => {
  test('create', () => {
    expect(R.validateCreate({ lengthWeeks: 4 }).value).toEqual({ sessionsPerWeek: 3, lengthWeeks: 4, start: 'next_monday', timezone: 'Australia/Melbourne' });
    expect(R.validateCreate({ lengthWeeks: 12, sessionsPerWeek: 7, start: 'today', timezone: 'UTC' }).ok).toBe(true);
    for (const bad of [{}, { lengthWeeks: 8 }, { lengthWeeks: '4' }, { lengthWeeks: 4, sessionsPerWeek: 0 },
      { lengthWeeks: 4, sessionsPerWeek: 8 }, { lengthWeeks: 4, sessionsPerWeek: 2.5 }, { lengthWeeks: 4, sessionsPerWeek: '3' },
      { lengthWeeks: 4, start: 'tomorrow' }, { lengthWeeks: 4, timezone: 'Mars/Base' }, [], 'x']) {
      expect(R.validateCreate(bad).ok).toBe(false);
    }
  });
  test('patch needs exactly one action', () => {
    expect(R.validatePatch({ sessionsPerWeek: 4 }).value).toEqual({ action: 'target', sessionsPerWeek: 4 });
    expect(R.validatePatch({ pause: { weeks: 2 } }).value).toEqual({ action: 'pause', weeks: 2, startWeek: null });
    expect(R.validatePatch({ pause: { weeks: 1, startWeek: '2026-11-09' } }).ok).toBe(true);
    expect(R.validatePatch({ cancelPause: true }).value).toEqual({ action: 'cancelPause' });
    for (const bad of [{}, null, [], { sessionsPerWeek: 4, cancelPause: true }, { sessionsPerWeek: 9 }, { cancelPause: false },
      { pause: { weeks: 3 } }, { pause: { weeks: 1, startWeek: '2026-11-10' } }, { pause: { weeks: 1, extra: 1 } }, { pause: 1 }, { lengthWeeks: 12 }]) {
      expect(R.validatePatch(bad).ok).toBe(false);
    }
  });
  test('session body: under 10 minutes and bad shapes are rejected', () => {
    const ok = R.validateSessionBody({ date: '2026-11-03', activityType: ' Run  <b>1 ', durationMin: 30 });
    expect(ok.value).toEqual({ date: '2026-11-03', activityType: 'Run b1', durationMin: 30 });
    expect(R.validateSessionBody({ date: '2026-11-03', activityType: 'Run', durationMin: 9 }).code).toBe('duration_too_short');
    expect(R.validateSessionBody({ date: '2026-11-03', activityType: 'Run', durationMin: 10 }).ok).toBe(true);
    expect(R.validateSessionBody({ date: '2026-11-03', activityType: 'Run', durationMin: 601 }).code).toBe('duration_too_long');
    expect(R.validateSessionBody({ date: '2026-11-03', activityType: 'Run', durationMin: 20.5 }).code).toBe('invalid_duration');
    expect(R.validateSessionBody({ date: '2026-11-03', activityType: 'Run', durationMin: '20' }).code).toBe('invalid_duration');
    expect(R.validateSessionBody({ date: '03/11/2026', activityType: 'Run', durationMin: 20 }).code).toBe('invalid_date');
    expect(R.validateSessionBody({ date: '2026-11-03', activityType: '   ', durationMin: 20 }).code).toBe('invalid_activity_type');
    expect(R.validateSessionBody({ date: '2026-11-03', activityType: '<>', durationMin: 20 }).code).toBe('invalid_activity_type');
    expect(R.validateSessionBody({ date: '2026-11-03', activityType: 'x'.repeat(41), durationMin: 20 }).code).toBe('invalid_activity_type');
    expect(R.validateSessionBody(null).ok).toBe(false);
  });
  test('idempotency key', () => {
    expect(R.validateIdempotencyKey('0b9f3c2e-1a2b-4c3d-8e9f-aabbccddeeff')).not.toBeNull();
    expect(R.validateIdempotencyKey('short')).toBeNull();
    expect(R.validateIdempotencyKey('has space in it here')).toBeNull();
    expect(R.validateIdempotencyKey(undefined)).toBeNull();
    expect(R.validateIdempotencyKey('a'.repeat(129))).toBeNull();
  });
});
