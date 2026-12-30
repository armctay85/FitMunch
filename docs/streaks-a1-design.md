# Streaks A1: commitment programs, data model, API and rules

Spec: v1-1-health-streaks-spec.md, Part A (A1, A5) and Shared rules. This PR is
backend only. A2 (card and log UI), A3 (badge awards, motion), A4 (coach view) and
iOS Part B use the tables and routes below unchanged.

Free for every signed-in user. No Premium gate. Food logging streak, goal weight,
workout_logs and progress_logs are not touched.

## 1. Files

| File | Role |
|---|---|
| lib/commitments-rules.js | Pure rules. No DB, no clock reads (now is passed in). Time zone and week maths, validation, week evaluation, streak and grace. |
| lib/commitments-service.js | DB operations on a pg client: load, lazy sync, create, edit target, pause, end, log session, tombstone, shares. |
| lib/commitments-routes.js | Express router factory `createCommitmentsRouter({ getPool, getJwtSecret, now })`. Mounted at /api/commitments in server.js. |
| lib/db-migrate.js | Additive DDL only (section 2). |
| api_server.js | Data export gains the new tables (EXPORT_TABLES plus two custom queries). |

## 2. DDL (additive, CREATE TABLE IF NOT EXISTS, all user data cascades from users)

```sql
CREATE TABLE IF NOT EXISTS commitment_programs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  length_weeks SMALLINT NOT NULL CHECK (length_weeks IN (4, 12)),
  timezone TEXT NOT NULL DEFAULT 'Australia/Melbourne',
  warm_up_start DATE,                       -- local date, null when no warm-up
  start_week DATE NOT NULL CHECK (EXTRACT(ISODOW FROM start_week) = 1),
  status TEXT NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming','active','completed','ended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS commitment_programs_one_open_uidx
  ON commitment_programs (user_id) WHERE status IN ('upcoming','active');
CREATE INDEX IF NOT EXISTS commitment_programs_user_idx ON commitment_programs (user_id, start_week DESC);

CREATE TABLE IF NOT EXISTS commitment_weeks (
  program_id UUID NOT NULL REFERENCES commitment_programs(id) ON DELETE CASCADE,
  week_start DATE NOT NULL CHECK (EXTRACT(ISODOW FROM week_start) = 1),
  target_n SMALLINT NOT NULL CHECK (target_n BETWEEN 1 AND 7),
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','kept','grace','missed','paused')),
  counted_sessions SMALLINT NOT NULL DEFAULT 0,
  finalised_at TIMESTAMPTZ,
  PRIMARY KEY (program_id, week_start)      -- the spec's unique (program_id, week_start)
);

CREATE TABLE IF NOT EXISTS commitment_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  program_id UUID NOT NULL REFERENCES commitment_programs(id) ON DELETE CASCADE,
  local_date DATE NOT NULL,
  activity_type TEXT NOT NULL,
  duration_min INTEGER NOT NULL CHECK (duration_min >= 10),
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','health')),
  dedupe_key TEXT NOT NULL,
  linked_manual BOOLEAN NOT NULL DEFAULT FALSE,
  is_primary BOOLEAN NOT NULL DEFAULT TRUE, -- ADDED, see note 1
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), -- ADDED, orders extras
  deleted_at TIMESTAMPTZ,
  UNIQUE (user_id, dedupe_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS commitment_sessions_one_primary_day_uidx
  ON commitment_sessions (user_id, local_date) WHERE is_primary AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS commitment_sessions_program_idx ON commitment_sessions (program_id, local_date);

CREATE TABLE IF NOT EXISTS user_badges (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge_key TEXT NOT NULL,
  earned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  seen_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, badge_key)
);

CREATE TABLE IF NOT EXISTS commitment_shares (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  coach_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  consent_version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, coach_user_id)
);
```

Note 1 (additions to the A5 column list). The spec wants "one active primary
session per user and local day" plus extras listed as extra. A unique index needs a
column to say which row is primary, so `is_primary` is added. `created_at` orders
extras so the earliest extra is promoted when a primary is removed. No A5 column is
renamed or dropped, so A2-A4 and iOS are unaffected.

## 3. Types (JSDoc, JSON is camelCase, dates are YYYY-MM-DD local strings)

```
Program  { id, status: 'upcoming'|'active'|'completed'|'ended', lengthWeeks: 4|12,
           timezone, warmUpStart: date|null, startWeek: date, endWeek: date (last Monday),
           endDate: date (last Sunday, moves later with a pause),
           sessionsPerWeek: int (target of the current or next unfinished week),
           pause: null | { startWeek: date, weeks: 1|2, started: bool, cancellable: bool },
           createdAt, endedAt|null }
Week     { weekStart: date, targetN, state: 'open'|'kept'|'grace'|'missed'|'paused',
           countedSessions, finalisedAt|null, block: 1..3|null, provisional: bool,
           current: bool, extraSessions }
Session  { id, programId, localDate, activityType, durationMin, source: 'manual'|'health',
           counted: bool (primary), extra: bool, warmUp: bool, weekStart, createdAt }
Streak   { current, best, graceUsedInBlock: bool, block: 1..3|null }
Summary  { success: true, today: date, program: Program|null, thisWeek: Week|null,
           weeks: Week[], sessions: Session[], streak: Streak,
           outcome: null | { keptWeeks, graceWeeks, missedWeeks, sessions, fullProgram: bool,
                             finished: bool },
           badges: [{ key, earnedAt, seenAt }] }   -- empty until A3 awards
```

## 4. API (all authenticated; mutations return the updated Summary)

| Method and path | Body | OK | Errors |
|---|---|---|---|
| GET /api/commitments/current | | 200 Summary (program null when the user never had one) | 401 |
| POST /api/commitments | { sessionsPerWeek 1-7 (default 3), lengthWeeks 4\|12 (required), start 'next_monday'(default)\|'today', timezone? (IANA, default Australia/Melbourne) } | 201 Summary | 400 validation, 401, 409 program_exists |
| PATCH /api/commitments/:id | exactly one of { sessionsPerWeek } , { pause: { weeks 1\|2, startWeek? } }, { cancelPause: true } | 200 Summary | 400, 401, 404, 409 (program not open, pause used, pause started, no weeks left) |
| POST /api/commitments/:id/end | | 200 Summary | 401, 404, 409 not_open |
| POST /api/commitments/sessions | header Idempotency-Key (required); { date, activityType, durationMin } | 201 new, 200 replay, both Summary + { sessionId, replayed } | 400 validation, 401, 409 no_program / idempotency_key_reused |
| DELETE /api/commitments/sessions/:id | | 200 Summary (tombstone, repeat is a no-op) | 401, 404 |
| GET /api/commitments/shares | | 200 { shares: [{ coachId, coachName, granted, grantedAt, revokedAt, consentVersion }] } | 401 |
| PUT /api/commitments/shares/:coachId | | 200 same shape for that coach | 401, 403 not_your_coach |
| DELETE /api/commitments/shares/:coachId | | 200 | 401, 404 |

Not in A1: POST /badges/seen (A3), coach routes and roster (A4), Health sync (B).
The share routes only store the client's consent. No coach route reads training
data in this PR.

Auth: Bearer session token through lib/session-token.js (same rules as the other
routers: no preview or purpose tokens). A valid token for a deleted account gets
401. Errors are `{ success:false, error, code }`; no internal messages leak.

## 5. Rules (Shared rules, made precise)

Time. Week = Monday 00:00 to next Monday 00:00 in program.timezone. All week and day
maths is on local YYYY-MM-DD strings (calendar arithmetic, never "add 7*24h"), so DST
cannot shift a week. Instants are only needed for "now" (-> local date) and for
finalisation, which is local Wednesday 00:00 after the week (= 48 hours after Sunday
ends; wall-clock so a DST change cannot move it).

Start. next_monday: start_week = next Monday (today if Monday), no warm-up, status
upcoming (active if start_week is today). today: if Monday, same as next_monday on
the same day. Otherwise warm_up_start = today, start_week = next Monday, status
active. Warm-up sessions are stored and logged but belong to no counted week.

Weeks. Rows are created for the length_weeks counted weeks at creation, target_n = N.
The week list may also contain paused rows. Counted index c (0-based, paused rows
skipped) gives block floor(c/4)+1.

Evaluation, per non-paused week in order, with carry-in streak s:
- counted >= target: kept, s += 1 (immediately, before the week ends).
- else if now is before the week's finalisation: unresolved (the current week, or a
  week that ended less than 48 hours ago). It changes nothing and uses no grace.
  Unresolved weeks are always the trailing weeks, so this is well defined.
- else missed: if s > 0 and grace for this block is unused, state grace, grace used,
  s unchanged. Otherwise state missed and s = 0. (A miss with s = 0 does not use grace.)
Best = max s seen, across all of the user's programs.

Counted sessions per week = active primary sessions with a local_date in the week.
At most one per local day; later ones that day are extras and never count.

Continuity. Program P carries the streak of the previous program Q when Q.status is
completed (not ended) and Q's last week + 7 days = P.start_week. Otherwise carry-in
is 0. Computed on every read from data, so a corrected log re-flows later programs.
Current streak shown: active or upcoming program: its running streak. Ended: 0 (best
kept). Completed: the final streak while today <= the Monday after the last week
(the only day a continuing program can start), then 0.

Session log. date: YYYY-MM-DD, not after today (program time zone), not before
today - 6, not before the program's first date (warm_up_start or start_week), week not
finalised. duration_min integer 10-600 (the 600 cap is a sanity limit, not in the
spec). activity type 1-40 chars, angle brackets and backticks stripped. Idempotent per
Idempotency-Key (8-128 chars of A-Z a-z 0-9 _ . : -): stored as dedupe_key
"manual:<key>". Same key and same payload returns the stored result (200); same key
with a different payload is 409. A replay of a tombstoned session does not bring it back.
Program covering a date: the user's non-ended program whose first date <= date < last
week + 7, so a Sunday can still be logged on Monday or Tuesday after the program
completes.

Edit N. Applies to every week from next Monday (local) on; earlier weeks keep their
target. Length cannot change.

Pause. Once per program, 1 or 2 consecutive full upcoming weeks (start >= next Monday,
rows must exist and be open). Those rows become paused and the same number of rows
are appended at the end, so the end date moves later. Paused weeks do not change the
streak or use grace and are not counted in blocks. Cancel is allowed only while the
pause has not started: rows return to open and the appended rows are deleted.

End early. Status ended, ended_at set, history kept. Weeks before the week it ended
in are judged normally (so they still settle after the 48-hour window); the week it
ended in and later weeks were never lived: kept only if already at N, never a miss,
never finalised. Current streak becomes 0, best stays. No completion outcome.

Completion. A program is completed when today is on or after its last week + 7.
`outcome.finished` is true when every non-paused week is resolved; fullProgram is true
when every non-paused week is kept (no grace). A3 reads these for the completion
badges; A1 awards none.

Lazy sync. Reads and mutations recompute weeks and statuses from sessions, then write
only changed rows (commitment_weeks.state, counted_sessions, finalised_at;
commitment_programs.status). Nothing depends on a cron.

## 6. Check against the spec (before code)

| Spec line | Where handled |
|---|---|
| N 1-7 default 3, 4 or 12 weeks, one active or upcoming | section 4 POST, partial unique index |
| next Monday default, or today, warm-up | section 5 Start |
| manual log date, type, duration, today and 6 days, finalisation, no future | section 5 Session log |
| existing workout_logs untouched; Count as a session is UI | no change to workout_logs |
| edit N from next Monday, length fixed | PATCH sessionsPerWeek |
| pause once, 1 or 2 weeks, end date moves, cancel before start | PATCH pause, cancelPause |
| end early keeps history | POST /end |
| Done check: 3 x 4, log one, reload 1 of 3, pause moves end date, future and <10 rejected | tests |
| Shared: week, session, kept, grace, finalisation, continuity | section 5 |
| A5 tables, partial unique index, cascade | section 2 |
| A5 endpoints for A1 | section 4 (badges/seen and coach routes deferred) |
| coach consent stored, off by default | commitment_shares, no row = not shared |

## 7. Open points for review (also in the PR report)

1. is_primary and created_at columns are additions to A5.
2. One open program per user plus "carries the streak when the next program starts
   the Monday after" means the user can only create the next program on or after
   that Monday (the old one cannot be open). The streak therefore stays alive for
   that one Monday.
3. timezone is accepted from the client (spec: zone captured at start), defaulting
   to Australia/Melbourne.
4. Max duration 600 minutes is a sanity cap added here.
