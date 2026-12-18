'use strict';
// Home latency fix: hot reads skip the DDL (with self-heal), the client Home reads overlap /auth/me,
// and the progress charts draw once Chart.js finishes loading.
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const api = read('api_server.js');
const html = read('public/app.html');

function routeBody(src, marker) {
  const start = src.indexOf(marker);
  if (start < 0) throw new Error('missing ' + marker);
  const next = src.indexOf('\nrouter.', start + marker.length);
  return src.slice(start, next < 0 ? undefined : next);
}
function fnBody(src, name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('missing ' + name);
  return src.slice(start, src.indexOf('\n}\n', start) + 3);
}

describe('storage: getUserById and getProfile', () => {
  let storage;
  let ensureSchema;
  let queue;

  beforeEach(() => {
    jest.resetModules();
    queue = [];
    ensureSchema = jest.fn().mockResolvedValue(undefined);
    jest.doMock('./lib/db-migrate', () => ({ ensureSchema }));
    jest.doMock('pg', () => ({ Pool: function Pool() {} }));
    // Each select chain is thenable and also supports orderBy().limit().
    jest.doMock('drizzle-orm/node-postgres', () => ({
      drizzle: () => ({
        select: () => {
          const run = () => {
            const next = queue.shift();
            return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
          };
          const chain = {
            from: () => chain,
            where: () => chain,
            orderBy: () => chain,
            limit: () => chain,
            then: (a, b) => run().then(a, b),
          };
          return chain;
        },
      }),
    }));
    storage = require('./server/storage');
  });

  const pgErr = (code) => Object.assign(new Error('pg ' + code), { code });

  test.each(['getUserById', 'getProfile'])('%s skips ensureSchema with { ensureSchema: false }', async (fn) => {
    queue.push([{ id: 'x' }]);
    const row = await storage[fn]('x', { ensureSchema: false });
    expect(row).toEqual({ id: 'x' });
    expect(ensureSchema).not.toHaveBeenCalled();
  });

  test.each(['getUserById', 'getProfile'])('%s still runs ensureSchema by default', async (fn) => {
    queue.push([{ id: 'x' }]);
    await storage[fn]('x');
    expect(ensureSchema).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['getUserById', '42P01'],
    ['getUserById', '42703'],
    ['getProfile', '42P01'],
    ['getProfile', '42703'],
  ])('%s self-heals once on %s', async (fn, code) => {
    queue.push(pgErr(code), [{ id: 'healed' }]);
    const row = await storage[fn]('x', { ensureSchema: false });
    expect(row).toEqual({ id: 'healed' });
    expect(ensureSchema).toHaveBeenCalledTimes(1);
  });

  const drizzleErr = (code) => Object.assign(new Error('Failed query'), {
    cause: Object.assign(new Error('relation does not exist'), { code }),
  });

  test.each([
    ['getUserById', '42P01'],
    ['getUserById', '42703'],
    ['getProfile', '42P01'],
    ['getProfile', '42703'],
  ])('%s self-heals once on a drizzle-wrapped %s', async (fn, code) => {
    queue.push(drizzleErr(code), [{ id: 'healed' }]);
    const row = await storage[fn]('x', { ensureSchema: false });
    expect(row).toEqual({ id: 'healed' });
    expect(ensureSchema).toHaveBeenCalledTimes(1);
  });

  test.each(['getUserById', 'getProfile'])('%s rethrows a drizzle-wrapped error with another code', async (fn) => {
    queue.push(drizzleErr('23505'));
    await expect(storage[fn]('x', { ensureSchema: false })).rejects.toMatchObject({ cause: { code: '23505' } });
    expect(ensureSchema).not.toHaveBeenCalled();
  });

  test.each(['getUserById', 'getProfile'])('%s does not retry other errors or a second failure', async (fn) => {
    queue.push(pgErr('57014'));
    await expect(storage[fn]('x', { ensureSchema: false })).rejects.toMatchObject({ code: '57014' });
    expect(ensureSchema).not.toHaveBeenCalled();
    queue.push(pgErr('42P01'), pgErr('42P01'));
    await expect(storage[fn]('x', { ensureSchema: false })).rejects.toMatchObject({ code: '42P01' });
    expect(ensureSchema).toHaveBeenCalledTimes(1);
  });
});

describe('api_server.js hot read routes', () => {
  test('GET /auth/me skips the DDL and reads the role row in parallel', () => {
    const body = routeBody(api, "router.get('/auth/me'");
    expect(body).toMatch(/Promise\.all\(\[\s*getUserById\(decoded\.userId, \{ ensureSchema: false \}\)/);
    expect(body).toMatch(/typeof decoded\.userId === 'string' && UUID_RE\.test\(decoded\.userId\)/);
    expect(body).toMatch(/Promise\.resolve\(\{ rows: \[\] \}\)/);
    expect(body).toMatch(/User not found\./);
  });

  test('GET /portal/me skips the DDL for the user and profile reads', () => {
    const body = routeBody(api, "router.get('/portal/me'");
    expect(body).toMatch(/getUserById\(userId, \{ ensureSchema: false \}\)/);
    expect(body).toMatch(/getProfile\(userId, \{ ensureSchema: false \}\)/);
  });

  test('GET /user/profile/:userId skips the DDL', () => {
    const body = routeBody(api, "router.get('/user/profile/:userId'");
    expect(body).toMatch(/getProfile\(req\.params\.userId, \{ ensureSchema: false \}\)/);
  });

  test('userFilters skips the DDL', () => {
    expect(fnBody(api, 'userFilters')).toMatch(/getProfile\(userId, \{ ensureSchema: false \}\)/);
  });

  test('GET /meal-plans reads plans and filters in parallel', () => {
    const body = routeBody(api, "router.get('/meal-plans'");
    expect(body).toMatch(/Promise\.all\(\[\s*_pool\.query\('SELECT \* FROM meal_plans WHERE user_id=\$1 ORDER BY created_at DESC'[^\n]*\n\s*userFilters\(req\.user\.userId\)/);
  });
});

describe('app.html boot prefetch', () => {
  const boot = fnBody(html, 'boot');
  const load = fnBody(html, 'loadPortalHome');

  test('tokenRoleHint decodes defensively and defaults to client', () => {
    const src = fnBody(html, 'tokenRoleHint');
    const tokenRoleHint = new Function('atob', src + '; return tokenRoleHint;')((s) => Buffer.from(s, 'base64').toString('binary'));
    const tok = (o) => 'h.' + Buffer.from(JSON.stringify(o)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') + '.s';
    expect(tokenRoleHint(tok({ role: 'pt' }))).toBe('pt');
    expect(tokenRoleHint(tok({ userId: 'u' }))).toBe('client');
    expect(tokenRoleHint('garbage')).toBeNull();
    expect(tokenRoleHint('a.!!!.c')).toBeNull();
    expect(tokenRoleHint(undefined)).toBeNull();
  });

  test('boot starts both prefetches before awaiting /auth/me, only for non-PT tokens', () => {
    const guard = boot.indexOf("params.get('subscribed') !== '1' && tokenRoleHint(S.token) !== 'pt'");
    const portal = boot.indexOf("S.bootPortalPrefetch = { p: API('/portal/me').then((r) => ({ ok: true, data: r }), (err) => ({ ok: false, err })) };");
    const meals = boot.indexOf('S.bootMealPlansPrefetch = { p: Promise.resolve().then(() => readMealPlans()).catch(() => ({ kind: \'error\' })) };');
    const me = boot.indexOf("await API('/auth/me')");
    expect(guard).toBeGreaterThan(-1);
    expect(portal).toBeGreaterThan(guard);
    expect(meals).toBeGreaterThan(portal);
    expect(me).toBeGreaterThan(meals);
    expect(boot.indexOf("params.get('subscribed') === '1'")).toBeLessThan(guard);
  });

  test('boot clears the prefetches when /auth/me fails or the role is not client', () => {
    expect(boot).toMatch(/if \(!me\.success\) \{ S\.bootPortalPrefetch = null; S\.bootMealPlansPrefetch = null; logout\(\); return; \}/);
    expect(boot).toMatch(/if \(S\.role !== 'client'\) \{ S\.bootPortalPrefetch = null; S\.bootMealPlansPrefetch = null; \}/);
    expect(fnBody(html, 'logout')).toMatch(/S\.bootPortalPrefetch = null;\s*S\.bootMealPlansPrefetch = null;/);
  });

  test('loadPortalHome consumes each boot prefetch once and keeps the profile read', () => {
    expect(load).toMatch(/const bootMp = S\.bootMealPlansPrefetch;\s*S\.bootMealPlansPrefetch = null;\s*S\.mealPlansPrefetch = \{ ticket, at: Date\.now\(\), p: bootMp\.p \};/);
    expect(load).toMatch(/const bootPortal = S\.bootPortalPrefetch;\s*S\.bootPortalPrefetch = null;/);
    expect(load).toMatch(/throw \(res && res\.err\) \|\| new Error\('portal_prefetch_failed'\)/);
    expect(load).toMatch(/paintPortalPayload\(res\.data, ticket\)/);
    expect(load).toMatch(/API\('\/portal\/me'\)\.then\(\(r\) => paintPortalPayload\(r, ticket\)\)/);
    expect(load).toMatch(/p: Promise\.resolve\(readMealPlans\(\)\)/);
    expect(load).toMatch(/API\('\/user\/profile\/' \+ S\.user\.id\)/);
  });
});

describe('app.html progress charts', () => {
  const load = fnBody(html, 'loadProgressLog');

  test('loadProgressLog binds one once-only load listener on the Chart.js script', () => {
    expect(load).toMatch(/typeof Chart === 'undefined' && !window\._fmChartLoadBound/);
    expect(load).toMatch(/document\.querySelector\('script\[src\*="\/js\/chart\.umd\.min\.js"\]'\)/);
    expect(load).toMatch(/window\._fmChartLoadBound = true;/);
    expect(load).toMatch(/addEventListener\('load', \(\) => \{[\s\S]*window\._fmChartLoadBound = false;[\s\S]*renderProgressCharts\(window\._lastProgressData\);[\s\S]*\}, \{ once: true \}\)/);
    expect(load).not.toMatch(/new Chart\(/);
  });

  test('renderProgressCharts draws the weight and body-fat charts', () => {
    const calls = [];
    function Chart(ctx, cfg) { calls.push(cfg.data.datasets[0].data); this.destroy = () => {}; this.resize = () => {}; this.update = () => {}; }
    const el = () => ({ getContext: () => ({}), style: {} });
    const doc = { getElementById: () => el() };
    const win = { requestAnimationFrame: (f) => f(), fmBodyFat: { bodyFatValue: (p) => p.bf, bodyFatChartSeries: (rows) => rows.map((p) => p.bf) } };
    const render = new Function('Chart', 'document', 'window', fnBody(html, 'renderProgressCharts') + '; return renderProgressCharts;')(Chart, doc, win);
    render([
      { date: '2026-01-01', weight: '80', bf: 20 },
      { date: '2026-01-08', weight: '79', bf: 19 },
    ]);
    expect(calls).toEqual([[80, 79], [20, 19]]);
    calls.length = 0;
    render([{ date: '2026-01-01', weight: '80' }]);
    expect(calls).toEqual([]);
  });

  test('weight chart is robust: showLine, no animation, rounded ticks, resize repaint', () => {
    const render = fnBody(html, 'renderProgressCharts');
    expect(render).toMatch(/data:weights, showLine:true,/);
    expect(render).toMatch(/animation:false/);
    expect(render).toMatch(/callback:v=>\(Math\.round\(Number\(v\)\*10\)\/10\)\+'kg'/);
    expect(render).toMatch(/\.resize\(\)/);
    expect(render).toMatch(/\.update\('none'\)/);
    expect(render).toMatch(/window\[key\] !== chart/);
  });

  test('repaint runs resize and update on the live chart only', () => {
    const resized = [];
    function Chart() { this.destroy = () => {}; this.resize = () => resized.push('resize'); this.update = (m) => resized.push('update:' + m); }
    const el = () => ({ getContext: () => ({}), style: {} });
    const win = { requestAnimationFrame: (f) => f(), fmBodyFat: { bodyFatValue: () => null, bodyFatChartSeries: () => [] } };
    const render = new Function('Chart', 'document', 'window', fnBody(html, 'renderProgressCharts') + '; return renderProgressCharts;')(Chart, { getElementById: () => el() }, win);
    render([{ date: '2026-01-01', weight: '80' }, { date: '2026-01-08', weight: '79' }]);
    expect(resized).toEqual(['resize', 'update:none']);
  });

  test('loadProgressLog re-checks Chart right after binding the load listener', () => {
    expect(load).toMatch(/addEventListener\('load'[\s\S]*\}, \{ once: true \}\);[\s\S]*typeof Chart !== 'undefined'[\s\S]*renderProgressCharts\(window\._lastProgressData\)/);
  });

  test('every Chart use stays inside a function', () => {
    const uses = html.split('\n').filter((l) => /\bnew Chart\(|typeof Chart\b/.test(l));
    expect(uses.length).toBeGreaterThan(0);
    uses.forEach((l) => expect(l.startsWith(' ')).toBe(true));
  });
});
