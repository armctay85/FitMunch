'use strict';

/**
 * Commitment programs: database operations. Every function takes a pg client
 * (`db`, inside a transaction for mutations) and the caller's user id from the
 * session, never from the request. Mutations first lock the users row with
 * FOR NO KEY UPDATE, so one user's commitment writes run one at a time.
 *
 * Week states and program status are derived from sessions on every call and
 * written back only when they changed (lazy sync, no cron).
 */

const R = require('./commitments-rules');

const SHARE_CONSENT_VERSION = 1;

class CommitmentError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'CommitmentError';
    this.status = status;
    this.code = code;
  }
}

const PROGRAM_COLS = `id, user_id, length_weeks, timezone,
  to_char(warm_up_start, 'YYYY-MM-DD') AS warm_up_start,
  to_char(start_week, 'YYYY-MM-DD') AS start_week, status, created_at, ended_at`;

async function lockUser(db, userId) {
  const r = await db.query('SELECT id, pt_id FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
  return r.rows[0] || null;
}

function mapProgram(r) {
  return {
    id: r.id,
    userId: r.user_id,
    lengthWeeks: r.length_weeks,
    timezone: r.timezone,
    warmUpStart: r.warm_up_start || null,
    startWeek: r.start_week,
    status: r.status,
    createdAt: r.created_at,
    endedAt: r.ended_at || null,
    endedAtMs: r.ended_at ? new Date(r.ended_at).getTime() : null,
  };
}

function mapSession(r) {
  return {
    id: r.id,
    programId: r.program_id,
    localDate: r.local_date,
    activityType: r.activity_type,
    durationMin: r.duration_min,
    source: r.source,
    isPrimary: r.is_primary,
    createdAt: r.created_at,
  };
}

async function loadAll(db, userId) {
  const pr = await db.query(
    `SELECT ${PROGRAM_COLS} FROM commitment_programs WHERE user_id = $1 ORDER BY start_week, created_at, id`,
    [userId]
  );
  const programs = pr.rows.map(mapProgram);
  if (!programs.length) return [];
  const ids = programs.map((p) => p.id);
  const wr = await db.query(
    `SELECT program_id, to_char(week_start, 'YYYY-MM-DD') AS week_start, target_n, state, counted_sessions, finalised_at
       FROM commitment_weeks WHERE program_id = ANY($1::uuid[]) ORDER BY program_id, week_start`,
    [ids]
  );
  const sr = await db.query(
    `SELECT id, program_id, to_char(local_date, 'YYYY-MM-DD') AS local_date, activity_type, duration_min, source, is_primary, created_at
       FROM commitment_sessions WHERE user_id = $1 AND deleted_at IS NULL ORDER BY local_date, created_at, id`,
    [userId]
  );
  return programs.map((program) => ({
    program,
    weeks: wr.rows.filter((w) => w.program_id === program.id).map((w) => ({
      weekStart: w.week_start,
      targetN: w.target_n,
      paused: w.state === 'paused',
      dbState: w.state,
      dbCounted: w.counted_sessions,
      dbFinalisedMs: w.finalised_at ? new Date(w.finalised_at).getTime() : null,
    })),
    sessions: sr.rows.filter((s) => s.program_id === program.id).map(mapSession),
  }));
}

/**
 * Recompute everything for the user at nowMs, write back what changed and return
 * the evaluated model: { items: [{program, weeks, sessions, ev, carryIn}], current, best }.
 */
async function syncUser(db, userId, nowMs) {
  const items = await loadAll(db, userId);
  const statusChanges = [];
  for (const it of items) {
    if (!it.weeks.length) continue;
    const next = R.statusFor(it.program, it.weeks, nowMs);
    if (next !== it.program.status) {
      statusChanges.push([it.program.id, next]);
      it.program = { ...it.program, status: next };
    }
  }
  for (const [id, status] of statusChanges) {
    await db.query('UPDATE commitment_programs SET status = $2 WHERE id = $1 AND status <> $2', [id, status]);
  }
  const agg = R.evaluateUser(items, nowMs);
  for (const it of agg.items) {
    for (let i = 0; i < it.weeks.length; i++) {
      const w = it.weeks[i];
      const e = it.ev.weeks[i];
      const fin = e.finalisedAt || null;
      if (w.dbState !== e.state || w.dbCounted !== e.countedSessions || w.dbFinalisedMs !== fin) {
        await db.query(
          `UPDATE commitment_weeks SET state = $3, counted_sessions = $4, finalised_at = $5
            WHERE program_id = $1 AND week_start = $2`,
          [it.program.id, w.weekStart, e.state, e.countedSessions, fin ? new Date(fin) : null]
        );
        w.dbState = e.state;
        w.dbCounted = e.countedSessions;
        w.dbFinalisedMs = fin;
      }
    }
  }
  return agg;
}

function openItem(agg) {
  return agg.items.find((it) => it.program.status === 'upcoming' || it.program.status === 'active') || null;
}

function iso(ms) {
  return ms ? new Date(ms).toISOString() : null;
}

function weekJson(e) {
  return {
    weekStart: e.weekStart,
    targetN: e.targetN,
    state: e.state,
    countedSessions: e.countedSessions,
    extraSessions: e.extraSessions,
    finalisedAt: iso(e.finalisedAt),
    block: e.block,
    provisional: e.provisional,
    current: e.current,
  };
}

function programJson(it, nowMs) {
  const p = it.program;
  const today = R.localDate(nowMs, p.timezone);
  const evWeeks = it.ev.weeks;
  const paused = evWeeks.filter((w) => w.state === 'paused');
  const isOpen = p.status === 'upcoming' || p.status === 'active';
  const pause = paused.length
    ? { startWeek: paused[0].weekStart, weeks: paused.length, started: paused[0].weekStart <= today,
        cancellable: isOpen && paused[0].weekStart > today }
    : null;
  const thisWeekStart = R.weekStartOf(today);
  const cur = evWeeks.find((w) => w.weekStart === thisWeekStart && w.state !== 'paused')
    || evWeeks.find((w) => w.weekStart > thisWeekStart && w.state !== 'paused')
    || evWeeks[evWeeks.length - 1];
  const endWeek = evWeeks[evWeeks.length - 1].weekStart;
  return {
    id: p.id,
    status: p.status,
    lengthWeeks: p.lengthWeeks,
    timezone: p.timezone,
    warmUpStart: p.warmUpStart,
    startWeek: p.startWeek,
    endWeek,
    endDate: R.addDays(endWeek, 6),
    sessionsPerWeek: cur ? cur.targetN : null,
    pause,
    createdAt: p.createdAt ? new Date(p.createdAt).toISOString() : null,
    endedAt: p.endedAt ? new Date(p.endedAt).toISOString() : null,
  };
}

function sessionJson(s, it) {
  const warmUp = s.localDate < it.program.startWeek;
  return {
    id: s.id,
    programId: s.programId,
    localDate: s.localDate,
    activityType: s.activityType,
    durationMin: s.durationMin,
    source: s.source,
    counted: s.isPrimary && !warmUp,
    extra: !s.isPrimary,
    warmUp,
    weekStart: R.weekStartOf(s.localDate),
    createdAt: s.createdAt ? new Date(s.createdAt).toISOString() : null,
  };
}

async function summary(db, userId, nowMs, agg) {
  const model = agg || (await syncUser(db, userId, nowMs));
  const it = openItem(model) || model.items[model.items.length - 1] || null;
  const br = await db.query(
    'SELECT badge_key, earned_at, seen_at FROM user_badges WHERE user_id = $1 ORDER BY earned_at, badge_key',
    [userId]
  );
  const badges = br.rows.map((b) => ({
    key: b.badge_key,
    earnedAt: b.earned_at ? new Date(b.earned_at).toISOString() : null,
    seenAt: b.seen_at ? new Date(b.seen_at).toISOString() : null,
  }));
  if (!it) {
    return {
      success: true, today: R.localDate(nowMs, R.DEFAULT_TZ), program: null, thisWeek: null, weeks: [], sessions: [],
      streak: { current: 0, best: model.best, graceUsedInBlock: false, block: null }, outcome: null, badges,
    };
  }
  const p = it.program;
  const ev = it.ev;
  const closed = p.status === 'completed' || p.status === 'ended';
  return {
    success: true,
    today: R.localDate(nowMs, p.timezone),
    program: programJson(it, nowMs),
    thisWeek: ev.weeks.filter((w) => w.current && w.state !== 'paused').map(weekJson)[0] || null,
    weeks: ev.weeks.map(weekJson),
    sessions: it.sessions.map((s) => sessionJson(s, it)),
    streak: { current: model.current, best: model.best, graceUsedInBlock: ev.graceUsedInBlock, block: ev.block },
    outcome: closed ? {
      keptWeeks: ev.keptWeeks, graceWeeks: ev.graceWeeks, missedWeeks: ev.missedWeeks, sessions: ev.sessions,
      finished: p.status === 'completed' && ev.finished,
      fullProgram: p.status === 'completed' && ev.fullProgram,
    } : null,
    badges,
  };
}

// ---------- programs ----------

async function createProgram(db, userId, input, nowMs) {
  const agg = await syncUser(db, userId, nowMs);
  if (openItem(agg)) throw new CommitmentError(409, 'program_exists', 'You already have a program running or starting soon.');
  const today = R.localDate(nowMs, input.timezone);
  const { startWeek, warmUpStart } = R.planStart(input.start, today);
  const status = warmUpStart || startWeek <= today ? 'active' : 'upcoming';
  let programId;
  try {
    const ins = await db.query(
      `INSERT INTO commitment_programs (user_id, length_weeks, timezone, warm_up_start, start_week, status)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [userId, input.lengthWeeks, input.timezone, warmUpStart, startWeek, status]
    );
    programId = ins.rows[0].id;
  } catch (err) {
    if (err && err.code === '23505') throw new CommitmentError(409, 'program_exists', 'You already have a program running or starting soon.');
    throw err;
  }
  await db.query(
    `INSERT INTO commitment_weeks (program_id, week_start, target_n)
     SELECT $1, d, $3 FROM unnest($2::date[]) AS d`,
    [programId, R.weekStarts(startWeek, input.lengthWeeks), input.sessionsPerWeek]
  );
  return programId;
}

async function ownedOpen(db, userId, programId, nowMs) {
  const agg = await syncUser(db, userId, nowMs);
  const it = agg.items.find((x) => x.program.id === programId);
  if (!it) throw new CommitmentError(404, 'not_found', 'Program not found.');
  if (it.program.status !== 'upcoming' && it.program.status !== 'active') {
    throw new CommitmentError(409, 'not_open', 'This program has finished or ended.');
  }
  return it;
}

async function setTarget(db, userId, programId, n, nowMs) {
  const it = await ownedOpen(db, userId, programId, nowMs);
  const today = R.localDate(nowMs, it.program.timezone);
  const from = R.nextMonday(today);
  const r = await db.query(
    'UPDATE commitment_weeks SET target_n = $3 WHERE program_id = $1 AND week_start >= $2 RETURNING week_start',
    [programId, from, n]
  );
  if (!r.rows.length) throw new CommitmentError(409, 'no_weeks_left', 'There are no weeks left to change.');
}

async function pause(db, userId, programId, { weeks, startWeek }, nowMs) {
  const it = await ownedOpen(db, userId, programId, nowMs);
  if (it.weeks.some((w) => w.paused)) throw new CommitmentError(409, 'pause_used', 'A program can be paused once.');
  const today = R.localDate(nowMs, it.program.timezone);
  let minStart = R.nextMonday(today);
  if (it.program.startWeek > minStart) minStart = it.program.startWeek;
  const start = startWeek || minStart;
  if (start < minStart) throw new CommitmentError(400, 'pause_too_early', 'A pause must start next Monday or later.');
  const wanted = R.weekStarts(start, weeks);
  const rows = wanted.map((ws) => it.weeks.find((w) => w.weekStart === ws));
  if (rows.some((w) => !w || w.dbState !== 'open')) {
    throw new CommitmentError(409, 'pause_out_of_range', 'Those weeks are not in your program.');
  }
  const last = it.weeks[it.weeks.length - 1];
  await db.query(
    "UPDATE commitment_weeks SET state = 'paused' WHERE program_id = $1 AND week_start = ANY($2::date[])",
    [programId, wanted]
  );
  await db.query(
    `INSERT INTO commitment_weeks (program_id, week_start, target_n)
     SELECT $1, d, $3 FROM unnest($2::date[]) AS d`,
    [programId, R.weekStarts(R.addDays(last.weekStart, 7), weeks), last.targetN]
  );
}

async function cancelPause(db, userId, programId, nowMs) {
  const it = await ownedOpen(db, userId, programId, nowMs);
  const paused = it.weeks.filter((w) => w.paused);
  if (!paused.length) throw new CommitmentError(409, 'no_pause', 'There is no pause to cancel.');
  const today = R.localDate(nowMs, it.program.timezone);
  if (paused[0].weekStart <= today) throw new CommitmentError(409, 'pause_started', 'The pause has already started.');
  const trailing = it.weeks.slice(it.weeks.length - paused.length).map((w) => w.weekStart);
  await db.query('DELETE FROM commitment_weeks WHERE program_id = $1 AND week_start = ANY($2::date[])', [programId, trailing]);
  await db.query(
    "UPDATE commitment_weeks SET state = 'open' WHERE program_id = $1 AND week_start = ANY($2::date[]) AND state = 'paused'",
    [programId, paused.map((w) => w.weekStart)]
  );
}

async function endProgram(db, userId, programId, nowMs) {
  await ownedOpen(db, userId, programId, nowMs);
  await db.query("UPDATE commitment_programs SET status = 'ended', ended_at = $2 WHERE id = $1", [programId, new Date(nowMs)]);
}

// ---------- sessions ----------

function samePayload(row, v) {
  return row.local_date === v.date && row.activity_type === v.activityType && row.duration_min === v.durationMin;
}

async function findByKey(db, userId, dedupeKey) {
  const r = await db.query(
    `SELECT id, to_char(local_date, 'YYYY-MM-DD') AS local_date, activity_type, duration_min
       FROM commitment_sessions WHERE user_id = $1 AND dedupe_key = $2`,
    [userId, dedupeKey]
  );
  return r.rows[0] || null;
}

/** @returns {{sessionId:string, replayed:boolean}} */
async function addSession(db, userId, key, v, nowMs) {
  const dedupeKey = 'manual:' + key;
  const replay = (row) => {
    if (!samePayload(row, v)) {
      throw new CommitmentError(409, 'idempotency_key_reused', 'That request id was already used for a different session.');
    }
    return { sessionId: row.id, replayed: true };
  };
  const existing = await findByKey(db, userId, dedupeKey);
  if (existing) return replay(existing);

  const agg = await syncUser(db, userId, nowMs);
  const open = openItem(agg);
  const latest = agg.items[agg.items.length - 1] || null;
  const tz = (open || latest || { program: { timezone: R.DEFAULT_TZ } }).program.timezone;
  const today = R.localDate(nowMs, tz);
  if (v.date > today) throw new CommitmentError(400, 'future_date', 'You cannot log a session in the future.');
  if (v.date < R.addDays(today, -R.LOG_WINDOW_DAYS)) {
    throw new CommitmentError(400, 'date_too_old', 'You can log today and the previous ' + R.LOG_WINDOW_DAYS + ' days.');
  }
  const covering = agg.items.find((it) => it.program.status !== 'ended' && it.weeks.length
    && R.firstDate(it.program) <= v.date && v.date < R.endMonday(it.weeks));
  if (!covering) {
    if (open && v.date < R.firstDate(open.program)) {
      throw new CommitmentError(400, 'before_program', 'Your program starts on ' + R.firstDate(open.program) + '.');
    }
    throw new CommitmentError(409, 'no_program', 'Start a program before logging sessions.');
  }
  const ctz = covering.program.timezone;
  if (nowMs >= R.finalisationMs(R.weekStartOf(v.date), ctz)) {
    throw new CommitmentError(400, 'week_closed', 'That week is closed. Sessions can be added until 48 hours after it ends.');
  }
  const prim = await db.query(
    'SELECT 1 FROM commitment_sessions WHERE user_id = $1 AND local_date = $2 AND is_primary AND deleted_at IS NULL',
    [userId, v.date]
  );
  const ins = await db.query(
    `INSERT INTO commitment_sessions (user_id, program_id, local_date, activity_type, duration_min, source, dedupe_key, is_primary)
     VALUES ($1, $2, $3, $4, $5, 'manual', $6, $7)
     ON CONFLICT (user_id, dedupe_key) DO NOTHING RETURNING id`,
    [userId, covering.program.id, v.date, v.activityType, v.durationMin, dedupeKey, prim.rows.length === 0]
  );
  if (!ins.rows.length) {
    const again = await findByKey(db, userId, dedupeKey);
    if (again) return replay(again);
    throw new CommitmentError(409, 'conflict', 'Please try again.');
  }
  return { sessionId: ins.rows[0].id, replayed: false };
}

async function deleteSession(db, userId, sessionId) {
  const r = await db.query(
    `SELECT id, to_char(local_date, 'YYYY-MM-DD') AS local_date, is_primary, deleted_at
       FROM commitment_sessions WHERE id = $1 AND user_id = $2`,
    [sessionId, userId]
  );
  const row = r.rows[0];
  if (!row) throw new CommitmentError(404, 'not_found', 'Session not found.');
  if (row.deleted_at) return;
  await db.query('UPDATE commitment_sessions SET deleted_at = now() WHERE id = $1', [sessionId]);
  if (row.is_primary) {
    // Promote the earliest extra from that day so the day still counts once.
    await db.query(
      `UPDATE commitment_sessions SET is_primary = TRUE WHERE id = (
         SELECT id FROM commitment_sessions
          WHERE user_id = $1 AND local_date = $2 AND NOT is_primary AND deleted_at IS NULL
          ORDER BY created_at, id LIMIT 1)`,
      [userId, row.local_date]
    );
  }
}

// ---------- coach consent (stored only; no coach route reads training data in A1) ----------

function shareJson(r) {
  return {
    coachId: r.coach_user_id,
    coachName: r.coach_name || null,
    granted: !!r.granted_at && !r.revoked_at,
    grantedAt: r.granted_at ? new Date(r.granted_at).toISOString() : null,
    revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
    consentVersion: r.consent_version == null ? null : r.consent_version,
  };
}

async function linkedCoach(db, userId, coachId) {
  const r = await db.query(
    `SELECT u.name FROM users me
       JOIN pt_clients pc ON pc.client_id = me.id AND pc.pt_id = $2 AND COALESCE(pc.status, 'active') = 'active'
       JOIN users u ON u.id = pc.pt_id
      WHERE me.id = $1 AND me.pt_id = $2`,
    [userId, coachId]
  );
  return r.rows[0] || null;
}

async function listShares(db, userId) {
  const r = await db.query(
    `SELECT me.pt_id AS coach_user_id, u.name AS coach_name, s.granted_at, s.revoked_at, s.consent_version
       FROM users me
       JOIN pt_clients pc ON pc.client_id = me.id AND pc.pt_id = me.pt_id AND COALESCE(pc.status, 'active') = 'active'
       JOIN users u ON u.id = me.pt_id
       LEFT JOIN commitment_shares s ON s.user_id = me.id AND s.coach_user_id = me.pt_id
      WHERE me.id = $1`,
    [userId]
  );
  return r.rows.map(shareJson);
}

async function grantShare(db, userId, coachId) {
  const coach = await linkedCoach(db, userId, coachId);
  if (!coach) throw new CommitmentError(403, 'not_your_coach', 'That coach is not linked to your account.');
  const r = await db.query(
    `INSERT INTO commitment_shares (user_id, coach_user_id, consent_version) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, coach_user_id) DO UPDATE SET
       granted_at = CASE WHEN commitment_shares.revoked_at IS NULL THEN commitment_shares.granted_at ELSE now() END,
       revoked_at = NULL, consent_version = $3
     RETURNING coach_user_id, granted_at, revoked_at, consent_version`,
    [userId, coachId, SHARE_CONSENT_VERSION]
  );
  return shareJson({ ...r.rows[0], coach_name: coach.name });
}

async function revokeShare(db, userId, coachId) {
  const r = await db.query(
    `UPDATE commitment_shares SET revoked_at = COALESCE(revoked_at, now())
      WHERE user_id = $1 AND coach_user_id = $2
      RETURNING coach_user_id, granted_at, revoked_at, consent_version`,
    [userId, coachId]
  );
  if (!r.rows[0]) throw new CommitmentError(404, 'not_found', 'You have not shared with that coach.');
  return shareJson(r.rows[0]);
}

module.exports = {
  CommitmentError, SHARE_CONSENT_VERSION, lockUser, syncUser, summary,
  createProgram, setTarget, pause, cancelPause, endProgram, addSession, deleteSession,
  listShares, grantShare, revokeShare,
};
