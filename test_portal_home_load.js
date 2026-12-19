'use strict';
// Home and My Plan must not sit on a spinner. /portal/me runs its independent
// reads together and keeps the same JSON. Home starts profile and portal
// together. A failed portal read shows a retry on both screens.

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { publicUser, publicProfile } = require('./lib/public-user');

const USER = '11111111-1111-4111-8111-111111111111';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fitmunch-dev-secret';

const reads = [];
let inflight = 0;
let peak = 0;

function track(label, value) {
  inflight += 1;
  peak = Math.max(peak, inflight);
  reads.push({ label, inflight });
  return new Promise((resolve) => {
    setTimeout(() => {
      inflight -= 1;
      resolve(value);
    }, 30);
  });
}

const fixture = {
  user: {
    id: USER,
    name: 'Casey Client',
    email: 'casey@example.test',
    emailVerified: true,
    createdAt: '2026-01-02T00:00:00.000Z',
    passwordHash: 'CANARY-PORTAL-HASH',
    stripeCustomerId: 'cus_CANARYPORTAL',
    settings: { resetToken: 'CANARY-PORTAL-RESET' },
    subscriptionTier: 'pro',
  },
  profile: {
    userId: USER,
    targetCalories: 2100,
    targetProtein: 140,
    targetCarbs: 180,
    targetFat: 60,
    fitnessGoal: 'maintain',
    secretNote: 'CANARY-PROFILE-SECRET',
  },
  assigned: [],
  ownWorkout: [],
  lists: [{ id: 3, name: 'Week shop', items: [] }],
  meals: [{ id: 8, date: '2026-12-15T01:00:00.000Z', calories: 420, meal_type: 'lunch' }],
  workouts: [{ id: 4, date: '2026-12-14T01:00:00.000Z' }],
  progress: [{ id: 2, weight: 80 }],
  favs: [{ id: 6, item_type: 'food', item_id: 'oats' }],
  pt: [{ name: 'Pat Trainer', email: 'pat@example.test' }],
};

jest.mock('pg', () => {
  const query = (...args) => mockQuery(...args);
  class Pool {
    query(...args) { return query(...args); }
    end() { return Promise.resolve(); }
  }
  return { Pool };
});

jest.mock('./server/storage.js', () => ({
  createUser: jest.fn(),
  getUserByEmail: jest.fn(),
  getUserById: jest.fn(),
  updateUserSubscription: jest.fn(),
  setAIDataConsent: jest.fn(),
  effectiveTier: (user) => (user && user.subscriptionTier ? String(user.subscriptionTier) : 'free'),
  consumerBillingFromUser: () => ({}),
  createOrUpdateProfile: jest.fn(),
  getProfile: jest.fn(),
  logMeal: jest.fn(),
  getMealLogsByDate: jest.fn(),
  getMealLogsForPeriod: jest.fn(),
  logWorkout: jest.fn(),
  getWorkoutLogsByDate: jest.fn(),
  getRecentWorkouts: jest.fn(),
  logProgress: jest.fn(),
  getProgressHistory: jest.fn(),
  trackEvent: jest.fn(),
  getFunnelStats: jest.fn(),
  db: {},
  schema: {},
}));

function mockQuery(sql) {
  const text = String(sql);
  if (text.includes('plan_assignments')) return track('assigned', { rows: fixture.assigned });
  if (text.includes('FROM workout_plans')) return track('ownWorkout', { rows: fixture.ownWorkout });
  if (text.includes('shopping_lists')) return track('lists', { rows: fixture.lists });
  if (text.includes('favourites')) return track('favs', { rows: fixture.favs });
  if (text.includes('pt_clients')) return track('pt', { rows: fixture.pt });
  return track('other', { rows: [] });
}

const storage = require('./server/storage.js');
const app = express();
app.use(express.json());
app.use('/api', require('./api_server'));

function sign(userId) {
  return 'Bearer ' + jwt.sign({ userId, name: 'Casey', email: 'casey@example.test', role: 'client' }, process.env.JWT_SECRET);
}

function armReads() {
  reads.length = 0;
  inflight = 0;
  peak = 0;
  storage.getUserById.mockImplementation(() => track('getUserById', fixture.user));
  storage.getProfile.mockImplementation(() => track('getProfile', fixture.profile));
  storage.getMealLogsForPeriod.mockImplementation(() => track('meals', fixture.meals));
  storage.getRecentWorkouts.mockImplementation(() => track('workouts', fixture.workouts));
  storage.getProgressHistory.mockImplementation(() => track('progress', fixture.progress));
}

function expectedBody() {
  const mealPlan = fixture.assigned.find((row) => row.plan_type === 'meal') || null;
  const assignedWorkout = fixture.assigned.find((row) => row.plan_type === 'workout') || null;
  return {
    success: true,
    user: publicUser(fixture.user, { subscriptionTier: storage.effectiveTier(fixture.user) }),
    profile: publicProfile(fixture.profile),
    mealPlan,
    workoutPlan: assignedWorkout || fixture.ownWorkout[0] || null,
    shoppingLists: fixture.lists,
    recentMeals: fixture.meals,
    recentWorkouts: fixture.workouts,
    progress: fixture.progress,
    favourites: fixture.favs,
    pt: fixture.pt[0] || null,
  };
}

describe('GET /api/portal/me', () => {
  beforeEach(() => {
    fixture.assigned = [{
      plan_type: 'meal',
      plan_id: 11,
      meal_plan_name: 'Trainer week',
      total_calories: 2100,
      meals: [],
    }];
    fixture.ownWorkout = [{
      id: 9,
      user_id: USER,
      workout_plan_name: 'Own split',
      workouts: [],
    }];
    armReads();
  });

  it('overlaps independent reads and returns the same portal shape', async () => {
    const res = await request(app).get('/api/portal/me').set('Authorization', sign(USER));
    expect(res.status).toBe(200);
    expect(res.body).toEqual(expectedBody());
    expect(JSON.stringify(res.body)).not.toMatch(/CANARY-PORTAL-HASH|cus_CANARYPORTAL|CANARY-PORTAL-RESET|CANARY-PROFILE-SECRET/);
    expect(reads.filter((row) => row.inflight > 1).length).toBeGreaterThan(1);
    expect(peak).toBeGreaterThan(1);
    expect(res.body.workoutPlan.workout_plan_name).toBe('Own split');
  });

  it('keeps an assigned workout ahead of the client\'s own saved program', async () => {
    fixture.assigned.push({
      plan_type: 'workout',
      plan_id: 12,
      workout_plan_name: 'Assigned split',
      workouts: [{ name: 'Squat' }],
    });
    const res = await request(app).get('/api/portal/me').set('Authorization', sign(USER));
    expect(res.status).toBe(200);
    expect(res.body.workoutPlan.workout_plan_name).toBe('Assigned split');
    expect(res.body.mealPlan.meal_plan_name).toBe('Trainer week');
    expect(res.body.pt).toEqual({ name: 'Pat Trainer', email: 'pat@example.test' });
  });

  it('rejects a non-uuid session before any portal read', async () => {
    const res = await request(app).get('/api/portal/me').set('Authorization', sign('not-a-uuid'));
    expect(res.status).toBe(401);
    expect(reads).toEqual([]);
    expect(peak).toBe(0);
  });
});

function sliceFn(html, name) {
  const token = `function ${name}(`;
  const i = html.indexOf(token);
  if (i < 0) return '';
  const start = html.lastIndexOf('\n', i) + 1;
  const end = html.indexOf('\n}\n', i);
  if (end < 0) throw new Error('no end for ' + name);
  return html.slice(start, end + 2);
}

function loadHomeFns(opts = {}) {
  const html = fs.readFileSync(path.join(__dirname, 'public', 'app.html'), 'utf8');
  const parts = ['calcStreak', 'escapeHtml', 'setHomeRetry', 'setHomeStaleNote', 'clearHomeLoading', 'maybePromptGoals', 'paintPortalLoadError', 'loadPortalHome', 'renderPortalPlan']
    .map((name) => sliceFn(html, name))
    .filter(Boolean);
  const body = [
    'let portalMeState = "loading";',
    'let portalHomeTicket = 0;',
    'let profileHomeTicket = 0;',
    'let portalFreshTicket = 0;',
    'let currentView = "portal-home";',
    parts.join('\n'),
    'return { loadPortalHome, renderPortalPlan, setView: (v) => { currentView = v; } };',
  ].join('\n');
  const els = {};
  function makeEl(id) {
    const el = {
      id,
      textContent: '',
      innerHTML: '',
      style: {},
      hidden: false,
      className: '',
      onclick: null,
      classList: { toggle() {} },
      attrs: {},
      setAttribute(k, v) { el.attrs[k] = v; },
      insertAdjacentElement(pos, child) {
        els[child.id] = child;
        el.after = child;
      },
    };
    els[id] = el;
    return el;
  }
  ['portal-pt-name', 'pm-meals', 'pm-cals', 'pm-workouts', 'pm-streak', 'home-week', 'portal-plan-body', 'portal-plan-sub', 'home-goals-nudge', 'pm-cals-sub', 'pm-cals-cta', 'ai-coach-card', 'home-mealplan', 'home-workoutplan'].forEach(makeEl);
  els['portal-pt-name'].textContent = 'Loading your data…';
  els['home-week'].style.display = 'none';
  ['pm-meals', 'pm-cals', 'pm-workouts', 'pm-streak'].forEach((id) => { els[id].textContent = '0'; });
  els['portal-plan-body'].innerHTML = '<div class="loader"></div>';
  const document = {
    getElementById: (id) => els[id] || null,
    createElement: () => makeEl(''),
  };
  if (opts.documentElement) document.documentElement = opts.documentElement;
  const S = { user: { id: 'u1', name: 'Casey Client' }, goals: null, token: 't', portalData: null };
  const started = [];
  let api = async (p) => {
    started.push(p);
    return { success: true, profile: null, recentMeals: [], recentWorkouts: [] };
  };
  const FMHomeWeek = {
    loggedTodayMeals: () => [],
    loggedTodayKcal: () => 0,
    formatCount: (n) => String(n),
    pickListedPlan: () => null,
    summary: () => null,
  };
  const store = { fm_goals_prompted: '1' };
  const opened = [];
  const hooks = {
    loadHomeWeek: async () => { fnsBox.homeWeek = true; },
    openOnboarding: () => { opened.push(1); },
  };
  const sessionStorage = opts.sessionStore ? {
    getItem: (key) => (Object.prototype.hasOwnProperty.call(opts.sessionStore, key) ? opts.sessionStore[key] : null),
    setItem: (key, value) => { opts.sessionStore[key] = value; },
  } : {
    getItem: (key) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null),
    setItem: (key, value) => { store[key] = value; },
  };
  const fns = new Function(
    'localStorage', 'document', 'S', 'API', 'FMHomeWeek', 'sessionStorage',
    'rememberProfileFilters', 'prefillDietTags', 'renderGoalTargets',
    'loadHomeWeek', 'openOnboarding', 'showHomeWeekError', 'readMealPlans',
    body
  )(
    opts.localStorage,
    document,
    S,
    (...args) => api(...args),
    FMHomeWeek,
    sessionStorage,
    () => {},
    () => {},
    () => { fnsBox.goalsPainted = true; },
    (...args) => hooks.loadHomeWeek(...args),
    () => hooks.openOnboarding(),
    // Models the real showHomeWeekError (app.html): un-hides the box, writes the week error and a retry.
    (box) => { box.style.display = ''; box.textContent = "Couldn't load your week, try again"; box.weekRetry = true; },
    async () => ({ kind: 'empty', body: { plans: [] } })
  );
  const fnsBox = { goalsPainted: false, homeWeek: false };
  return {
    html,
    els,
    S,
    started,
    fns,
    setApi: (next) => { api = next; },
    store,
    opened,
    hooks,
  };
}

describe('Home and My Plan loading', () => {
  it('shows an ellipsis in the stat tiles until numbers arrive', () => {
    const html = fs.readFileSync(path.join(__dirname, 'public', 'app.html'), 'utf8');
    for (const id of ['pm-meals', 'pm-cals', 'pm-workouts', 'pm-streak']) {
      expect(html).toMatch(new RegExp('id="' + id + '"[^>]*>…<'));
    }
  });

  it('starts profile and portal before either finishes, and paints whichever lands', async () => {
    const ctx = loadHomeFns();
    let releaseProfile;
    let releasePortal;
    const profileGate = new Promise((resolve) => { releaseProfile = resolve; });
    const portalGate = new Promise((resolve) => { releasePortal = resolve; });
    let profileSettled = false;
    ctx.setApi(async (p) => {
      ctx.started.push(p);
      if (String(p).startsWith('/user/profile')) {
        const body = await profileGate;
        profileSettled = true;
        return body;
      }
      if (p === '/portal/me') return portalGate;
      return {};
    });
    const pending = ctx.fns.loadPortalHome();
    try {
      await new Promise((r) => setImmediate(r));
      expect(ctx.started.some((p) => String(p).startsWith('/user/profile'))).toBe(true);
      expect(ctx.started).toContain('/portal/me');
      expect(profileSettled).toBe(false);
      expect(ctx.els['pm-meals'].textContent).toBe('…');
      releaseProfile({
        success: true,
        profile: { targetCalories: 1800, fitnessGoal: 'maintain', targetProtein: 120, targetCarbs: 150, targetFat: 50 },
      });
      await new Promise((r) => setImmediate(r));
      expect(ctx.S.goals.targetCalories).toBe(1800);
      expect(ctx.els['portal-pt-name'].textContent).toBe('Loading your data…');
      releasePortal({ success: true, recentMeals: [], recentWorkouts: [], pt: null });
      await pending;
      expect(ctx.els['portal-pt-name'].textContent).toBe('Track meals, scan receipts, hit your macros.');
      expect(String(ctx.els['pm-meals'].textContent)).toBe('0');
      expect(String(ctx.els['pm-cals'].textContent)).toBe('0');
    } finally {
      releaseProfile({});
      releasePortal({ success: true, recentMeals: [], recentWorkouts: [], pt: null });
    }
  });

  it('paints the portal line while the profile read is still in flight', async () => {
    const ctx = loadHomeFns();
    let releaseProfile;
    let releasePortal;
    const profileGate = new Promise((resolve) => { releaseProfile = resolve; });
    const portalGate = new Promise((resolve) => { releasePortal = resolve; });
    ctx.setApi(async (p) => {
      ctx.started.push(p);
      if (String(p).startsWith('/user/profile')) return profileGate;
      if (p === '/portal/me') return portalGate;
      return {};
    });
    const pending = ctx.fns.loadPortalHome();
    try {
      await new Promise((r) => setImmediate(r));
      expect(ctx.started).toContain('/portal/me');
      releasePortal({ success: true, recentMeals: [], recentWorkouts: [], pt: { name: 'Pat Trainer' } });
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      expect(ctx.els['portal-pt-name'].textContent).toBe('Managed by Pat Trainer');
    } finally {
      releaseProfile({ success: true, profile: null });
      releasePortal({ success: true, recentMeals: [], recentWorkouts: [], pt: null });
      await pending.catch(() => {});
    }
  });

  it('a failed portal read shows a retry on Home and My Plan and drops the spinner', async () => {
    const ctx = loadHomeFns();
    let portalCalls = 0;
    ctx.setApi(async (p) => {
      if (p === '/portal/me') {
        portalCalls += 1;
        if (portalCalls === 1) throw new Error('portal down');
        return { success: true, recentMeals: [], recentWorkouts: [], pt: null, mealPlan: null, workoutPlan: null };
      }
      if (String(p).startsWith('/user/profile')) return { success: true, profile: null };
      return {};
    });
    await ctx.fns.loadPortalHome();
    expect(ctx.els['portal-pt-name'].textContent).toBe("Couldn't load your data, try again");
    expect(ctx.els['portal-pt-name'].textContent).not.toMatch(/Loading your data/);
    const homeRetry = ctx.els['portal-home-retry'];
    expect(homeRetry && homeRetry.hidden).toBe(false);
    expect(homeRetry.textContent).toBe('Try again');
    ctx.fns.setView('portal-plan');
    await ctx.fns.renderPortalPlan();
    expect(ctx.els['portal-plan-body'].innerHTML).toMatch(/Couldn't load your data, try again/);
    expect(ctx.els['portal-plan-body'].innerHTML).toMatch(/id="portal-plan-retry"/);
    expect(ctx.els['portal-plan-body'].innerHTML).toMatch(/loadPortalHome\(\)/);
    expect(ctx.els['portal-plan-body'].innerHTML).not.toMatch(/loader/);

    await ctx.fns.loadPortalHome();
    expect(ctx.els['portal-pt-name'].textContent).toBe('Track meals, scan receipts, hit your macros.');
    expect(ctx.els['portal-home-retry'].hidden).toBe(true);
    expect(ctx.els['portal-home-retry'].style.display).toBe('none');
    expect(ctx.els['portal-plan-body'].innerHTML).not.toMatch(/Couldn't load your data, try again/);
    expect(ctx.els['portal-plan-body'].innerHTML).not.toMatch(/loader/);
    expect(ctx.els['portal-plan-body'].textContent || ctx.els['portal-plan-body'].innerHTML).toMatch(/No meal plan yet|No workout plan yet/);
  });

  function visibleHome(ctx) {
    const week = ctx.els['home-week'];
    const weekShown = week.style.display !== 'none';
    const line = ctx.els['portal-pt-name'].textContent;
    const retry = ctx.els['portal-home-retry'];
    const retries = (retry && !retry.hidden && retry.style.display !== 'none' ? 1 : 0) + (weekShown && week.weekRetry ? 1 : 0);
    const errors = (/Couldn't load your/.test(line) ? 1 : 0) + (weekShown && /Couldn't load your/.test(week.textContent) ? 1 : 0);
    return { weekShown, retries, errors };
  }
  const portalFailures = {
    rejection: async () => { throw new Error('portal down'); },
    'success false': async () => ({ success: false }),
  };

  Object.entries(portalFailures).forEach(([label, fail]) => {
    it(`first-load /portal/me failure (${label}) shows one error, one retry and keeps the week hidden`, async () => {
      const ctx = loadHomeFns();
      ctx.setApi(async (p) => {
        if (p === '/portal/me') return fail();
        if (String(p).startsWith('/user/profile')) return { success: true, profile: null };
        return {};
      });
      await ctx.fns.loadPortalHome();
      expect(visibleHome(ctx)).toEqual({ weekShown: false, retries: 1, errors: 1 });
      expect(ctx.S.portalData).toBeNull();
      ['pm-meals', 'pm-cals', 'pm-workouts', 'pm-streak'].forEach((id) => {
        expect(ctx.els[id].textContent).not.toBe('…');
      });
    });
  });

  Object.entries(portalFailures).forEach(([label, fail]) => {
    it(`a refresh whose /portal/me fails (${label}) keeps the data and tiles with one small retry`, async () => {
      const ctx = loadHomeFns();
      let fails = false;
      const good = { success: true, recentMeals: [], recentWorkouts: [], pt: null, mealPlan: { meal_plan_name: 'Kept week', total_calories: 2000 }, workoutPlan: null };
      ctx.setApi(async (p) => {
        if (p === '/portal/me') return fails ? fail() : good;
        if (String(p).startsWith('/user/profile')) return { success: true, profile: null };
        return {};
      });
      await ctx.fns.loadPortalHome();
      ctx.els['pm-meals'].textContent = '1';
      ctx.els['pm-cals'].textContent = '420';
      const headerBefore = ctx.els['portal-pt-name'].textContent;
      expect(ctx.S.portalData).toBe(good);
      fails = true;
      const pending = ctx.fns.loadPortalHome();
      expect(ctx.els['pm-meals'].textContent).toBe('1');
      expect(ctx.els['portal-pt-name'].textContent).toBe(headerBefore);
      await pending;
      expect(ctx.S.portalData).toBe(good);
      expect(ctx.els['pm-meals'].textContent).toBe('1');
      expect(ctx.els['pm-cals'].textContent).toBe('420');
      expect(ctx.els['portal-pt-name'].textContent).toBe(headerBefore);
      expect(visibleHome(ctx)).toEqual({ weekShown: false, retries: 1, errors: 0 });
      ctx.fns.setView('portal-plan');
      await ctx.fns.renderPortalPlan();
      expect(ctx.els['portal-plan-body'].innerHTML).toMatch(/Kept week/);
      expect(ctx.els['portal-plan-body'].innerHTML).not.toMatch(/Couldn't load your data/);
      fails = false;
      await ctx.fns.loadPortalHome();
      expect(ctx.els['portal-home-retry'].hidden).toBe(true);
      expect(visibleHome(ctx)).toEqual({ weekShown: false, retries: 0, errors: 0 });
    });
  });

  it('does not open goal setup when the profile with targets arrives after the portal', async () => {
    const ctx = loadHomeFns();
    delete ctx.store.fm_goals_prompted;
    let releaseProfile;
    const profileGate = new Promise((resolve) => { releaseProfile = resolve; });
    ctx.setApi(async (p) => {
      if (String(p).startsWith('/user/profile')) return profileGate;
      if (p === '/portal/me') return { success: true, recentMeals: [], recentWorkouts: [], pt: null, mealPlan: null, workoutPlan: null };
      return {};
    });
    const pending = ctx.fns.loadPortalHome();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(ctx.opened).toEqual([]);
    releaseProfile({
      success: true,
      profile: { targetCalories: 1800, fitnessGoal: 'maintain', targetProtein: 120, targetCarbs: 150, targetFat: 50 },
    });
    await pending;
    await new Promise((r) => setTimeout(r, 900));
    expect(ctx.S.goals.targetCalories).toBe(1800);
    expect(ctx.opened).toEqual([]);
    expect(ctx.store.fm_goals_prompted).toBeUndefined();
  });

  it('a failed refresh says it could not refresh, politely, and clears when a refresh succeeds', async () => {
    const ctx = loadHomeFns();
    let fails = false;
    const good = { success: true, recentMeals: [], recentWorkouts: [], pt: null, mealPlan: null, workoutPlan: null };
    ctx.setApi(async (p) => {
      if (p === '/portal/me') { if (fails) throw new Error('down'); return good; }
      return { success: true, profile: null };
    });
    await ctx.fns.loadPortalHome();
    expect(ctx.els['portal-home-stale']).toBeUndefined();
    fails = true;
    await ctx.fns.loadPortalHome();
    const note = ctx.els['portal-home-stale'];
    expect(note.textContent).toBe("Couldn't refresh, showing your last numbers");
    expect(note.hidden).toBe(false);
    expect(note.textContent).not.toMatch(/[–—]/);
    expect(note.attrs).toEqual({ role: 'status', 'aria-live': 'polite' });
    fails = false;
    await ctx.fns.loadPortalHome();
    expect(note.hidden).toBe(true);
    expect(note.textContent).toBe('');
  });

  it('a first-load failure shows no refresh note', async () => {
    const ctx = loadHomeFns();
    ctx.setApi(async (p) => { if (p === '/portal/me') throw new Error('down'); return { success: true, profile: null }; });
    await ctx.fns.loadPortalHome();
    expect(ctx.els['portal-home-stale']).toBeUndefined();
  });

  it('retrying from My Plan shows the loader while the retry is in flight', async () => {
    const ctx = loadHomeFns();
    let calls = 0;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    ctx.setApi(async (p) => {
      if (p === '/portal/me') { calls += 1; if (calls === 1) throw new Error('down'); return gate; }
      return { success: true, profile: null };
    });
    await ctx.fns.loadPortalHome();
    ctx.fns.setView('portal-plan');
    await ctx.fns.renderPortalPlan();
    expect(ctx.els['portal-plan-body'].innerHTML).toMatch(/portal-plan-retry/);
    const pending = ctx.fns.loadPortalHome();
    expect(ctx.els['portal-plan-body'].innerHTML).toMatch(/loader/);
    expect(ctx.els['portal-plan-body'].innerHTML).not.toMatch(/portal-plan-retry/);
    release({ success: true, recentMeals: [], recentWorkouts: [], pt: null, mealPlan: null, workoutPlan: null });
    await pending;
    expect(ctx.els['portal-plan-body'].innerHTML).not.toMatch(/loader/);
  });

  it('does not judge goals from the previous load during a refresh', async () => {
    const ctx = loadHomeFns();
    delete ctx.store.fm_goals_prompted;
    const old = { success: true, recentMeals: [], recentWorkouts: [], pt: null, mealPlan: null, workoutPlan: null };
    let releasePortal;
    let first = true;
    ctx.setApi(async (p) => {
      if (p === '/portal/me') {
        if (first) { first = false; return old; }
        return new Promise((resolve) => { releasePortal = resolve; });
      }
      return { success: true, profile: { targetCalories: 1800, fitnessGoal: 'maintain', targetProtein: 1, targetCarbs: 1, targetFat: 1 } };
    });
    ctx.store.fm_goals_prompted = '1';
    await ctx.fns.loadPortalHome();
    delete ctx.store.fm_goals_prompted;
    ctx.S.goals = null;
    // Refresh: profile has no targets this time, portal still in flight, old data on screen.
    ctx.setApi(async (p) => {
      if (p === '/portal/me') return new Promise((resolve) => { releasePortal = resolve; });
      return { success: true, profile: null };
    });
    const pending = ctx.fns.loadPortalHome();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setTimeout(r, 900));
    expect(ctx.opened).toEqual([]);
    expect(ctx.store.fm_goals_prompted).toBeUndefined();
    releasePortal(old);
    await pending;
    await new Promise((r) => setTimeout(r, 900));
    expect(ctx.opened).toEqual([1]);
  });

  it('API gives every request an abort timeout and AI calls a longer one', () => {
    const html = fs.readFileSync(path.join(__dirname, 'public', 'app.html'), 'utf8');
    expect(html).toMatch(/const API_TIMEOUT_MS = 30000;/);
    expect(html).toMatch(/const API_AI_TIMEOUT_MS = 95000;/);
    const start = html.indexOf('const API = async');
    const fn = html.slice(start, html.indexOf('\n};\n', start));
    expect(fn).toMatch(/AbortController/);
    expect(fn).toMatch(/clearTimeout\(timer\)/);
  });

  it('paints My Plan from portal data before the home week request finishes', async () => {
    const ctx = loadHomeFns();
    let releaseWeek;
    ctx.hooks.loadHomeWeek = () => new Promise((resolve) => { releaseWeek = resolve; });
    ctx.fns.setView('portal-plan');
    ctx.setApi(async (p) => {
      if (p === '/portal/me') {
        return {
          success: true,
          recentMeals: [],
          recentWorkouts: [],
          pt: null,
          mealPlan: { meal_plan_name: 'Trainer week', total_calories: 2100 },
          workoutPlan: null,
        };
      }
      if (String(p).startsWith('/user/profile')) return { success: true, profile: null };
      return {};
    });
    const pending = ctx.fns.loadPortalHome();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(ctx.els['portal-plan-body'].innerHTML).toMatch(/Trainer week/);
    expect(ctx.els['portal-plan-body'].innerHTML).not.toMatch(/loader/);
    releaseWeek();
    await pending;
  });
});

describe('Home polish: loading skeleton class and one-time onboarding prompt', () => {
  function rootStub(initial) {
    const set = new Set(initial);
    return { set, classList: { add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c) } };
  }
  function lsStub() {
    const data = {};
    return {
      data,
      getItem: (k) => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
      setItem: (k, v) => { data[k] = String(v); },
    };
  }
  const emptyPortal = { success: true, recentMeals: [], recentWorkouts: [], pt: null, mealPlan: null, workoutPlan: null };
  function emptyApi(ctx) {
    ctx.setApi(async (p) => {
      if (p === '/portal/me') return emptyPortal;
      return { success: true, profile: null };
    });
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  it('a successful load removes fm-home-loading', async () => {
    const root = rootStub(['fm-pending', 'fm-home-loading']);
    const ctx = loadHomeFns({ documentElement: root });
    emptyApi(ctx);
    await ctx.fns.loadPortalHome();
    expect(root.set.has('fm-home-loading')).toBe(false);
    expect(root.set.has('fm-pending')).toBe(true);
    expect(ctx.els['portal-pt-name'].textContent).toBe('Track meals, scan receipts, hit your macros.');
  });

  it('a first-load /portal/me failure removes fm-home-loading and keeps the readable error and Try again', async () => {
    const root = rootStub(['fm-home-loading']);
    const ctx = loadHomeFns({ documentElement: root });
    ctx.setApi(async (p) => {
      if (p === '/portal/me') throw new Error('down');
      return { success: true, profile: null };
    });
    await ctx.fns.loadPortalHome();
    expect(root.set.has('fm-home-loading')).toBe(false);
    expect(ctx.els['portal-pt-name'].textContent).toBe("Couldn't load your data, try again");
    expect(ctx.els['portal-home-retry'].textContent).toBe('Try again');
    expect(ctx.els['portal-home-retry'].hidden).toBe(false);
  });

  it('a failed refresh also clears fm-home-loading', async () => {
    const root = rootStub([]);
    const ctx = loadHomeFns({ documentElement: root });
    let fails = false;
    ctx.setApi(async (p) => {
      if (p === '/portal/me') { if (fails) throw new Error('down'); return emptyPortal; }
      return { success: true, profile: null };
    });
    await ctx.fns.loadPortalHome();
    root.classList.add('fm-home-loading');
    fails = true;
    await ctx.fns.loadPortalHome();
    expect(root.set.has('fm-home-loading')).toBe(false);
  });

  it('keeps the loading strings in the served DOM and clears the class in logout', () => {
    const html = fs.readFileSync(path.join(__dirname, 'public', 'app.html'), 'utf8');
    expect(html).toContain('Loading your data…');
    expect(sliceFn(html, 'logout')).toMatch(/clearHomeLoading\(\)/);
  });

  it('an empty account auto-opens onboarding once, and not again in a new tab', async () => {
    const ls = lsStub();
    const tab1 = {};
    const ctx = loadHomeFns({ localStorage: ls, sessionStore: tab1, documentElement: rootStub(['fm-home-loading']) });
    emptyApi(ctx);
    await ctx.fns.loadPortalHome();
    await wait(900);
    expect(ctx.opened).toEqual([1]);
    expect(tab1.fm_goals_prompted).toBe('1');
    expect(ls.data.fm_goals_prompted_u1).toBe('1');

    const tab2 = {};
    const ctx2 = loadHomeFns({ localStorage: ls, sessionStore: tab2, documentElement: rootStub(['fm-home-loading']) });
    emptyApi(ctx2);
    await ctx2.fns.loadPortalHome();
    await wait(900);
    expect(ctx2.opened).toEqual([]);
    expect(tab2.fm_goals_prompted).toBeUndefined();
  });

  it('a different account on the same browser still gets its one prompt', async () => {
    const ls = lsStub();
    ls.setItem('fm_goals_prompted_u1', '1');
    const ctx = loadHomeFns({ localStorage: ls, sessionStore: {} });
    ctx.S.user.id = 'u2';
    emptyApi(ctx);
    await ctx.fns.loadPortalHome();
    await wait(900);
    expect(ctx.opened).toEqual([1]);
    expect(ls.data.fm_goals_prompted_u2).toBe('1');
  });

  it('skips the auto-open without marking prompted while a checkout return banner is visible', async () => {
    const ls = lsStub();
    const tab = {};
    const ctx = loadHomeFns({ localStorage: ls, sessionStore: tab });
    ctx.els['checkout-return'] = { hidden: false };
    emptyApi(ctx);
    await ctx.fns.loadPortalHome();
    await wait(900);
    expect(ctx.opened).toEqual([]);
    expect(ls.data.fm_goals_prompted_u1).toBeUndefined();
    expect(tab.fm_goals_prompted).toBeUndefined();
  });

  it('without localStorage behaves as before: sessionStorage only', async () => {
    const tab = {};
    const ctx = loadHomeFns({ sessionStore: tab });
    emptyApi(ctx);
    await ctx.fns.loadPortalHome();
    await wait(900);
    expect(ctx.opened).toEqual([1]);
    expect(tab.fm_goals_prompted).toBe('1');
    await ctx.fns.loadPortalHome();
    await wait(900);
    expect(ctx.opened).toEqual([1]);
  });
});
