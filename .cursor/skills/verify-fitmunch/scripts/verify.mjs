#!/usr/bin/env node
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '../../../..');
const evidenceRoot = path.join(repoRoot, '.cursor/skills/verify-fitmunch/evidence');
const chromeCandidates = [
  process.env.CHROME,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/opt/google/chrome/chrome',
].filter(Boolean);

const TEST_PRICES = {
  premium: {
    id: 'price_1UcnAiGMuYRuJYDrOHq5rQdD',
    amount: 1999,
    currency: 'aud',
    interval: 'month',
    mode: 'setup',
    label: 'A$19.99 a month',
    customText: "14-day free trial, then A$19.99 a month. If this email or this card has already had a FitMunch trial, you'll be charged A$19.99 today.",
  },
  'premium-annual': {
    id: 'price_1UcnAmGMuYRuJYDrxOJKvqk2',
    amount: 14999,
    currency: 'aud',
    interval: 'year',
    mode: 'setup',
    label: 'A$149.99 a year',
    customText: "14-day free trial, then A$149.99 a year. If this email or this card has already had a FitMunch trial, you'll be charged A$149.99 today.",
  },
  'coach-39': {
    id: 'price_1UcnAqGMuYRuJYDrwBbdCaOC',
    amount: 3900,
    currency: 'aud',
    interval: 'month',
    mode: 'subscription',
    label: 'A$39 a month',
    customText: '',
  },
  'coach-79': {
    id: 'price_1UcnAuGMuYRuJYDrH1T7lMvB',
    amount: 7900,
    currency: 'aud',
    interval: 'month',
    mode: 'subscription',
    label: 'A$79 a month',
    customText: '',
  },
};

const PROMISE_ROWS = [
  ['Price', 'A$0 forever', 'A$19.99 a month', 'A$39 a month', 'A$79 a month'],
  ['Food, meal, workout and progress logging', 'Yes', 'Yes', 'Not included', 'Not included'],
  ['Shopping lists and favourites', 'Yes', 'Yes', 'Not included', 'Not included'],
  ['AI coach chat, meal plans, workout plans, receipt scans and the weekly review', 'Counted in the monthly allowance', 'Unlimited', 'Not included', 'Not included'],
  ['Meal plan from your targets when AI is not used', 'Yes', 'Yes', 'Not included', 'Not included'],
  ["7-day client meal plan from that client's targets", 'Not included', 'Not included', 'Yes', 'Yes'],
  ['Dietary flags on the client plan', 'Not included', 'Not included', 'Yes', 'Yes'],
  ['Draft supermarket list scaled to household size', 'Not included', 'Not included', 'Yes', 'Yes'],
  ['Practice name, accent colour and logo on the share page and PDF', 'Not included', 'Not included', 'Yes', 'Yes'],
  ['Share link or PDF', 'Not included', 'Not included', 'Yes', 'Yes'],
  ["Adherence from that client's meal logs", 'Not included', 'Not included', 'Yes', 'Yes'],
  ['Active clients', 'Not included', 'Not included', 'Up to 10', 'Unlimited'],
  ['14-day free trial', 'No', "Yes. Cancel before the trial ends and you are not charged. Premium: if this email or this card has already had a FitMunch trial, you'll be charged A$19.99 today.", 'Yes. Cancel before the trial ends and you are not charged.', 'Yes. Cancel before the trial ends and you are not charged.'],
];

const FEATURES = ['home', 'account', 'pricing', 'promise-rows', 'premium-checkout', 'coach-checkout'];

function brandMode(brand, mode) {
  return [brand, mode, ''].join('_');
}

function stripeMode(env = process.env) {
  const key = String(env.STRIPE_SECRET_KEY || '').trim();
  if (!key) return 'absent';
  if (key.startsWith(brandMode('sk', 'test'))) return 'test';
  return 'refuse';
}

function keyShape() {
  const brands = ['sk', 'rk'].join('|');
  const modes = ['test', 'live'].join('|');
  return new RegExp('(?:' + brands + ')_(?:' + modes + ')_[A-Za-z0-9_-]+', 'gi');
}

function redact(text, env = process.env) {
  let out = String(text ?? '');
  const key = String(env.STRIPE_SECRET_KEY || '').trim();
  if (key) out = out.split(key).join('[redacted]');
  out = out.replace(keyShape(), '[redacted]');
  out = out.replace(/https:\/\/checkout\.stripe\.com\/\S+/g, '[checkout-url]');
  return out;
}

function checkoutDecision(mode) {
  if (mode === 'test') return 'run';
  if (mode === 'absent') return 'skip';
  return 'refuse';
}

function shouldOpenCheckout(state, env = process.env) {
  return state?.stripe === 'test' && stripeMode(env) === 'test';
}

function judgeSession(session, price, expected) {
  const failures = [];
  if (!session || typeof session !== 'object') return ['missing-session'];
  if (session.livemode !== false) failures.push('livemode');
  if (session.mode !== expected.mode) failures.push(`mode=${session.mode || ''}`);
  const currency = String(session.currency || price?.currency || '').toLowerCase();
  if (currency !== 'aud') failures.push(`currency=${currency || 'missing'}`);
  const priceId = String(session.metadata?.priceId || price?.id || '');
  if (priceId !== expected.id) failures.push('price-id');
  if (!price || price.unit_amount !== expected.amount) failures.push(`amount=${price ? price.unit_amount : 'missing'}`);
  if (String(price?.currency || '').toLowerCase() !== 'aud') failures.push('price-currency');
  if (price && price.livemode !== false) failures.push('price-livemode');
  const recurring = price?.recurring || {};
  if (expected.mode === 'subscription' || expected.interval) {
    if (recurring.interval !== expected.interval) failures.push(`interval=${recurring.interval || 'missing'}`);
  }
  const message = session.custom_text?.submit?.message || '';
  if ((expected.customText || '') !== message) failures.push('custom-text');
  if (session.mode === 'setup' && Array.isArray(session.line_items?.data) && session.line_items.data.length) {
    failures.push('setup-has-line-items');
  }
  return failures;
}

function hostedPriceVisible(pageText, amountCents) {
  const text = String(pageText || '');
  const dollars = amountCents / 100;
  const fixed = dollars.toFixed(2);
  return text.includes(fixed) || text.includes(String(dollars)) || text.includes(`A$${dollars}`);
}

function pageHasCustomText(pageText, message) {
  const text = String(pageText || '').replace(/\s+/g, ' ');
  if (!message) return { ok: true, empty: true, found: false };
  return { ok: text.includes(message), empty: false, found: text.includes(message) };
}

function randomId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function qaPassword() {
  return `Verify${Math.random().toString(36).slice(2, 10)}9A`;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function findPostgresBin() {
  const roots = ['/usr/lib/postgresql', '/usr/lib/postgresql/16/bin'];
  const bins = [];
  if (fs.existsSync('/usr/lib/postgresql')) {
    for (const name of fs.readdirSync('/usr/lib/postgresql')) {
      const bin = path.join('/usr/lib/postgresql', name, 'bin');
      if (fs.existsSync(path.join(bin, 'initdb'))) bins.push(bin);
    }
  }
  return bins.sort().at(-1) || '';
}

function findChrome() {
  return chromeCandidates.find((candidate) => candidate && fs.existsSync(candidate)) || '';
}

async function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(value, null, 2));
  await fsp.rename(tmp, file);
}

async function readJson(file) {
  return JSON.parse(await fsp.readFile(file, 'utf8'));
}

function latestPointer() {
  return path.join(evidenceRoot, 'latest');
}

async function setLatest(runId) {
  await fsp.mkdir(evidenceRoot, { recursive: true });
  const pointer = latestPointer();
  const tmp = `${pointer}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, runId);
  await fsp.rename(tmp, pointer);
}

async function resolveRunId(explicit) {
  if (explicit) return explicit;
  const fromEnv = process.env.FM_VERIFY_RUN;
  if (fromEnv) return fromEnv;
  try {
    return (await fsp.readFile(latestPointer(), 'utf8')).trim();
  } catch {
    return '';
  }
}

async function loadRun(explicit) {
  const runId = await resolveRunId(explicit);
  if (!runId) throw new Error('No verification run. Launch one first.');
  const dir = path.join(evidenceRoot, runId);
  const state = await readJson(path.join(dir, 'run.json'));
  return state;
}

function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function procText(pid, name) {
  try {
    return fs.readFileSync(`/proc/${pid}/${name}`, 'utf8');
  } catch {
    return '';
  }
}

function isOurServer(state) {
  if (!pidAlive(state.pid)) return false;
  const cmdline = procText(state.pid, 'cmdline');
  const env = new Set(procText(state.pid, 'environ').split('\0'));
  return cmdline.includes('server.js')
    && env.has(`PORT=${state.port}`)
    && env.has(`DATABASE_URL=${state.databaseUrl}`);
}

async function stopPostgres(state) {
  if (!state?.pgBin || !state?.pgData) return;
  if (!fs.existsSync(state.pgData)) return;
  try {
    await execFileAsync(path.join(state.pgBin, 'pg_ctl'), ['-D', state.pgData, 'stop', '-m', 'fast'], { timeout: 20000 });
  } catch (err) {
    const message = String(err.stderr || err.message || '');
    if (!/not running|No such file|no server running|does not exist/i.test(message)) {
      process.stderr.write(`postgres stop: ${redact(message)}\n`);
    }
  }
}

async function startPostgres(run) {
  const pgBin = findPostgresBin();
  if (!pgBin) {
    throw new Error('PostgreSQL binaries are missing. Install them with: sudo apt-get install postgresql');
  }
  const pgPort = await freePort();
  const pgData = path.join(os.tmpdir(), `fitmunch-verify-${run.id}`, 'pg');
  await fsp.mkdir(path.dirname(pgData), { recursive: true });
  await execFileAsync(path.join(pgBin, 'initdb'), [
    '-D', pgData,
    '--username=fmverify',
    '--auth=trust',
    '--encoding=UTF8',
    '--locale=C',
    '--no-sync',
  ]);
  await fsp.writeFile(path.join(pgData, 'pg_hba.conf'), [
    'local all all trust',
    'host all all 127.0.0.1/32 trust',
    'host all all ::1/128 trust',
    '',
  ].join('\n'));
  await execFileAsync(path.join(pgBin, 'pg_ctl'), [
    '-D', pgData,
    '-l', path.join(path.dirname(pgData), 'pg.log'),
    '-w',
    'start',
    '-o',
    `-c listen_addresses=127.0.0.1 -c port=${pgPort} -c unix_socket_directories=${path.dirname(pgData)}`,
  ]);
  const databaseUrl = `postgres://fmverify@127.0.0.1:${pgPort}/postgres`;
  return { pgBin, pgData, pgPort, databaseUrl };
}

function childEnv(state) {
  const env = { ...process.env };
  env.NODE_ENV = 'development';
  env.PORT = String(state.port);
  env.DATABASE_URL = state.databaseUrl;
  env.DATABASE_SSL = '0';
  env.JWT_SECRET = 'fitmunch-verify-jwt';
  env.VERCEL = '';
  env.VERCEL_ENV = '';
  env.RAILWAY_ENVIRONMENT = '';
  env.RESEND_API_KEY = '';
  env.STRIPE_PRICE_PREMIUM_ANNUAL = TEST_PRICES['premium-annual'].id;
  env.STRIPE_COACH_39_PRICE_ID = TEST_PRICES['coach-39'].id;
  env.STRIPE_COACH_79_PRICE_ID = TEST_PRICES['coach-79'].id;
  if (state.stripe === 'test') {
    env.STRIPE_SECRET_KEY = String(process.env.STRIPE_SECRET_KEY || '').trim();
    env.STRIPE_TEST_PRICE_OVERRIDE = '1';
    env.STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE = TEST_PRICES.premium.id;
  } else {
    env.STRIPE_SECRET_KEY = '';
    env.STRIPE_TEST_PRICE_OVERRIDE = '';
    env.STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE = '';
  }
  return env;
}

async function waitForHealth(baseUrl) {
  const deadline = Date.now() + 30000;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
      const body = await response.json();
      if (response.ok && body.status === 'ok' && body.service === 'fitmunch') return body;
      last = JSON.stringify(body);
    } catch (err) {
      last = err.message;
    }
    await delay(200);
  }
  throw new Error(`Server did not become ready. Last health reply: ${redact(last)}`);
}

async function ensureSchema(databaseUrl) {
  process.env.DATABASE_URL = databaseUrl;
  process.env.DATABASE_SSL = '0';
  const dbMigrate = require(path.join(repoRoot, 'lib/db-migrate.js'));
  const ok = await dbMigrate.ensureSchema();
  if (typeof dbMigrate.endPoolForTests === 'function') await dbMigrate.endPoolForTests();
  if (!ok) throw new Error('Schema migration did not finish. The instance is not usable yet.');
}

async function launch() {
  const mode = stripeMode();
  const decision = checkoutDecision(mode);
  if (decision === 'refuse') {
    throw Object.assign(new Error('stripe: refused. STRIPE_SECRET_KEY must be unset or start with the test prefix. No Stripe call was made.'), { code: 'STRIPE_REFUSED' });
  }
  await reapDeadRuns();
  const id = randomId();
  const dir = path.join(evidenceRoot, id);
  await fsp.mkdir(dir, { recursive: true });
  const port = await freePort();
  const pg = await startPostgres({ id });
  const state = {
    id,
    dir,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    pid: 0,
    stripe: mode,
    ...pg,
    startedAt: new Date().toISOString(),
  };
  activeState = state;
  await writeJson(path.join(dir, 'run.json'), state);
  await setLatest(id);
  try {
    await ensureSchema(state.databaseUrl);
  } catch (err) {
    await cleanupRun(state);
    throw err;
  }
  const logPath = path.join(dir, 'server.log');
  const logFd = fs.openSync(logPath, 'a');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: repoRoot,
    env: childEnv(state),
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  fs.closeSync(logFd);
  state.pid = child.pid;
  activeState = state;
  await writeJson(path.join(dir, 'run.json'), state);
  await setLatest(id);
  try {
    await waitForHealth(state.baseUrl);
  } catch (err) {
    await cleanupRun(state);
    throw err;
  }
  return state;
}

async function doctor(explicit) {
  const state = await loadRun(explicit);
  const problems = [];
  if (!isOurServer(state)) problems.push('server process is not the one this run started');
  let health = null;
  let pricing = null;
  try {
      const response = await fetch(`${state.baseUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
    health = await response.json();
    if (!response.ok || health.status !== 'ok' || health.service !== 'fitmunch') problems.push('health is not ok');
  } catch (err) {
    problems.push(`health request failed: ${err.message}`);
  }
  try {
    const response = await fetch(`${state.baseUrl}/api/pricing/config`, { signal: AbortSignal.timeout(2000) });
    pricing = await response.json();
    if (!response.ok || pricing.premiumAmount !== 'A$19.99' || pricing.premiumAnnual !== true) {
      problems.push('pricing config is not the verification catalog');
    }
    if (pricing.coach39Amount !== 'A$39' || pricing.coach79Amount !== 'A$79') problems.push('coach prices are not A$39 and A$79');
  } catch (err) {
    problems.push(`pricing config failed: ${err.message}`);
  }
  if (problems.length) {
    throw new Error(`doctor failed: ${problems.join('; ')}`);
  }
  return { state, health, pricing };
}

async function browserFor(state, width = 1440) {
  const chrome = findChrome();
  if (!chrome) throw new Error('Chrome is missing. Set CHROME to a Chrome or Chromium binary.');
  let chromium;
  try {
    ({ chromium } = require(path.join(repoRoot, 'node_modules/playwright-core')));
  } catch {
    throw new Error('playwright-core is missing. From the repo root run: npm install');
  }
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  return { browser, context, page, baseUrl: state.baseUrl };
}

async function waitForAppOrAuthError(page, errorSelector) {
  const outcome = await Promise.race([
    page.waitForURL(/\/app\.html/).then(() => 'app'),
    page.locator(`${errorSelector}.show`).waitFor().then(() => 'error'),
  ]);
  if (outcome === 'error') {
    const message = (await page.locator(errorSelector).innerText()).replace(/\s+/g, ' ').trim();
    throw new Error(message || 'Account request failed.');
  }
}

async function shot(page, dir, name) {
  const png = path.join(dir, `${name}.png`);
  await page.screenshot({ path: png, fullPage: false });
  let aria = '';
  try {
    aria = await page.locator('body').ariaSnapshot();
  } catch (err) {
    aria = `aria snapshot failed: ${err.message}`;
  }
  await fsp.writeFile(path.join(dir, `${name}.aria.txt`), aria);
  return png;
}

async function driveHome(state) {
  const session = await browserFor(state);
  try {
    await session.page.goto(`${state.baseUrl}/`, { waitUntil: 'domcontentloaded' });
    await session.page.getByRole('heading', { level: 1, name: 'Your body wrote the trolley.' }).waitFor();
    const png = await shot(session.page, state.dir, 'home');
    return `home ok heading="Your body wrote the trolley." screenshot=${path.relative(repoRoot, png)}`;
  } finally {
    await session.browser.close();
  }
}

async function driveAccount(state) {
  const session = await browserFor(state);
  const email = `qa-${state.id}@verify.fitmunch.invalid`;
  const password = qaPassword();
  const name = 'QA Verify';
  try {
    await session.page.goto(`${state.baseUrl}/login.html#register`, { waitUntil: 'domcontentloaded' });
    await session.page.locator('#reg-name').fill(name);
    await session.page.locator('#reg-email').fill(email);
    await session.page.locator('#reg-password').fill(password);
    await session.page.locator('#register-btn').click();
    await waitForAppOrAuthError(session.page, '#register-error');
    await session.page.locator('button.btn-logout:visible').filter({ hasText: /^Sign out$/ }).waitFor();
    const me = await session.page.evaluate(async () => {
      const token = localStorage.getItem('fm_token');
      const response = await fetch('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } });
      return response.json();
    });
    if (!me.success || me.user?.email !== email) {
      throw new Error(`Signed-up account did not read back. email=${me.user?.email || 'missing'}`);
    }
    await shot(session.page, state.dir, 'account-signed-up');
    await session.page.locator('button.btn-logout:visible').filter({ hasText: /^Sign out$/ }).click();
    await session.page.waitForURL(/\/login\.html/);
    await session.page.locator('#login-email').fill(email);
    await session.page.locator('#login-password').fill(password);
    await session.page.locator('#login-btn').click();
    await waitForAppOrAuthError(session.page, '#login-error');
    const again = await session.page.evaluate(async () => {
      const token = localStorage.getItem('fm_token');
      const response = await fetch('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } });
      return response.json();
    });
    if (!again.success || again.user?.email !== email) throw new Error('Sign-in did not restore the QA account.');
    const png = await shot(session.page, state.dir, 'account-signed-in');
    state.qa = { email, name };
    await writeJson(path.join(state.dir, 'run.json'), state);
    return `account ok email=${email} screenshot=${path.relative(repoRoot, png)}`;
  } finally {
    await session.browser.close();
  }
}

async function readPromiseRows(page) {
  return page.locator('table.plan-compare tbody tr').evaluateAll((rows) => rows.map((row) => {
    const cells = [...row.querySelectorAll('th, td')].map((cell) => (cell.innerText || '').replace(/\s+/g, ' ').trim());
    return cells;
  }));
}

const PRICE_SPOTS = [
  ['#premium-price', 'price'],
  ['#premium-trial-note', 'note'],
  ['#premium-trial-compare', 'trial'],
  ['h1', 'h1'],
  ['.pr-hero-copy p', 'hero'],
  ['#faq', 'faq'],
  ['#terms-plain', 'terms'],
];

async function readPricing(page) {
  const spots = {};
  for (const [sel, name] of PRICE_SPOTS) {
    spots[name] = (await page.locator(sel).first().innerText()).replace(/\s+/g, ' ').trim();
  }
  const hrefs = await page.locator('a[data-fm-plan="premium"]').evaluateAll((els) => els.map((a) => a.getAttribute('href') || ''));
  const coach = (await page.locator('article').filter({ has: page.getByRole('link', { name: 'See Coach plans' }) }).innerText()).replace(/\s+/g, ' ').trim();
  return { spots, hrefs, coach };
}

function assertYearly(read, width) {
  const problems = [];
  if (!read.spots.price.includes('A$149.99')) problems.push(`price "${read.spots.price}"`);
  if (!read.spots.note.includes('A$149.99 a year') || !read.spots.note.includes('Premium:')) problems.push('yearly note');
  if (!read.spots.trial.includes('A$149.99 today') || !read.spots.trial.includes('Premium:')) problems.push('yearly trial cell');
  if (!read.spots.h1.includes('The full week')) problems.push('h1');
  for (const name of ['hero', 'faq', 'terms']) {
    if (!read.spots[name].includes('Premium:')) problems.push(`${name} missing Premium:`);
  }
  if (read.hrefs.length < 2) problems.push(`annual links ${read.hrefs.length}`);
  if (!read.hrefs.every((href) => href.includes('billing=annual'))) problems.push('a premium link missed billing=annual');
  if (!read.coach.includes('A$39') || !read.coach.includes('A$79')) problems.push('coach teaser');
  if (problems.length) throw new Error(`yearly ${width}px: ${problems.join('; ')}`);
}

function assertMonthlyRestored(read) {
  const problems = [];
  for (const [name, text] of Object.entries(read.spots)) {
    if (!text.includes('A$19.99')) problems.push(`${name} "${text.slice(0, 80)}"`);
  }
  for (const name of ['note', 'trial', 'hero', 'faq', 'terms']) {
    if (!read.spots[name].includes('Premium:')) problems.push(`${name} missing Premium:`);
  }
  if (read.hrefs.some((href) => href.includes('billing=annual'))) problems.push('billing=annual remained after Monthly');
  if (problems.length) throw new Error(`monthly restored: ${problems.join('; ')}`);
}

async function drivePricing(state) {
  const wide = await browserFor(state, 1440);
  let wideShot = '';
  let monthly = '';
  let yearly = '';
  let links = 0;
  try {
    await wide.page.goto(`${state.baseUrl}/pricing`, { waitUntil: 'domcontentloaded' });
    await wide.page.locator('#billing-toggle').waitFor({ state: 'visible' });
    monthly = (await wide.page.locator('#premium-price').innerText()).replace(/\s+/g, ' ').trim();
    if (!monthly.includes('A$19.99')) throw new Error(`Monthly price read "${monthly}"`);
    await shot(wide.page, state.dir, 'pricing-monthly');
    await wide.page.getByRole('button', { name: /^Yearly/ }).click();
    await wide.page.waitForFunction(() => (document.querySelector('#premium-price')?.innerText || '').includes('A$149.99'));
    const yearlyRead = await readPricing(wide.page);
    assertYearly(yearlyRead, 1440);
    yearly = yearlyRead.spots.price;
    links = yearlyRead.hrefs.length;
    wideShot = await shot(wide.page, state.dir, 'pricing-yearly');
    await wide.page.getByRole('button', { name: 'Monthly' }).click();
    await wide.page.waitForFunction(() => (document.querySelector('#premium-price')?.innerText || '').includes('A$19.99'));
    assertMonthlyRestored(await readPricing(wide.page));
  } finally {
    await wide.browser.close();
  }
  const narrow = await browserFor(state, 390);
  let narrowShot = '';
  try {
    await narrow.page.goto(`${state.baseUrl}/pricing`, { waitUntil: 'domcontentloaded' });
    await narrow.page.locator('#billing-toggle').waitFor({ state: 'visible' });
    await narrow.page.getByRole('button', { name: /^Yearly/ }).click();
    await narrow.page.waitForFunction(() => (document.querySelector('#premium-price')?.innerText || '').includes('A$149.99'));
    const phone = await readPricing(narrow.page);
    assertYearly(phone, 390);
    narrowShot = await shot(narrow.page, state.dir, 'pricing-yearly-390');
  } finally {
    await narrow.browser.close();
  }
  return `pricing ok width=1440 monthly="${monthly}" yearly="${yearly}" annual_links=${links} premium_label=yes coach_teaser=A$39/A$79 screenshot=${path.relative(repoRoot, wideShot)} pricing ok width=390 yearly="${yearly}" annual_links=${links} premium_label=yes screenshot=${path.relative(repoRoot, narrowShot)}`;
}

async function drivePromiseRows(state) {
  const session = await browserFor(state);
  try {
    await session.page.goto(`${state.baseUrl}/pricing`, { waitUntil: 'domcontentloaded' });
    await session.page.locator('#billing-toggle').waitFor({ state: 'visible' });
    await session.page.getByRole('button', { name: 'Monthly' }).click();
    await session.page.locator('table.plan-compare').waitFor();
    const rows = await readPromiseRows(session.page);
    const failures = [];
    if (rows.length !== PROMISE_ROWS.length) failures.push(`row count ${rows.length} != ${PROMISE_ROWS.length}`);
    PROMISE_ROWS.forEach((expected, index) => {
      const actual = rows[index] || [];
      expected.forEach((cell, cellIndex) => {
        if ((actual[cellIndex] || '') !== cell) {
          failures.push(`row ${index + 1} cell ${cellIndex + 1} read "${actual[cellIndex] || ''}"`);
        }
      });
    });
    if (failures.length) throw new Error(failures.slice(0, 6).join('; '));
    await session.page.locator('table.plan-compare').screenshot({ path: path.join(state.dir, 'promise-rows.png') });
    let aria = '';
    try {
      aria = await session.page.locator('table.plan-compare').ariaSnapshot();
    } catch (err) {
      aria = err.message;
    }
    await fsp.writeFile(path.join(state.dir, 'promise-rows.aria.txt'), aria);
    return `promise-rows ok count=${rows.length} screenshot=${path.relative(repoRoot, path.join(state.dir, 'promise-rows.png'))}`;
  } finally {
    await session.browser.close();
  }
}

async function stripeClient() {
  const key = String(process.env.STRIPE_SECRET_KEY || '').trim();
  if (!key.startsWith(brandMode('sk', 'test'))) throw new Error('stripe: refused before creating a client');
  const Stripe = require(path.join(repoRoot, 'node_modules/stripe'));
  return new Stripe(key, { apiVersion: '2026-03-25.dahlia' });
}

async function readHostedText(page) {
  const chunks = [];
  for (const frame of page.frames()) {
    try {
      chunks.push(await frame.locator('body').innerText({ timeout: 5000 }));
    } catch {
      continue;
    }
  }
  return chunks.join('\n').replace(/\s+/g, ' ').trim();
}

async function capturePost(page, urlPart, action) {
  let status = 0;
  let payload = {};
  let finish = () => {};
  const done = new Promise((resolve) => { finish = resolve; });
  const pattern = `**${urlPart}`;
  await page.route(pattern, async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    try {
      const upstream = await route.fetch();
      const text = await upstream.text();
      status = upstream.status();
      try { payload = JSON.parse(text); } catch { payload = {}; }
      await route.fulfill({
        status: upstream.status(),
        headers: upstream.headers(),
        body: text,
      });
    } catch {
      try { await route.abort(); } catch { /* request already closed */ }
    } finally {
      finish();
    }
  });
  try {
    await action();
    await Promise.race([done, delay(25000)]);
  } finally {
    await page.unroute(pattern).catch(() => {});
  }
  return { status, payload };
}

async function finishCheckout({ page, dir, captured, expected, shotName }) {
  const payload = captured?.payload || {};
  const status = captured?.status || 0;
  if (status < 200 || status >= 300 || !payload.url || !payload.id) {
    throw new Error(`Checkout did not open. status=${status} error=${redact(payload.error || payload.message || '')}`);
  }
  if (!String(payload.id).startsWith('cs_test_')) throw new Error(`Checkout session is not a test session id: ${String(payload.id).slice(0, 8)}`);
  const stripe = await stripeClient();
  let session;
  let price;
  let result = '';
  let trialError = null;
  const stripeErrors = [];
  try {
    try { session = await stripe.checkout.sessions.retrieve(payload.id); } catch (err) {
      throw new Error(`Checkout session retrieve failed: ${redact(err.message)}`);
    }
    if (session.livemode !== false) throw new Error('Refusing a Checkout session Stripe marked livemode=true');
    price = await stripe.prices.retrieve(expected.id);
    const failures = judgeSession(session, price, expected);
    await page.goto(payload.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    let hosted = '';
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      hosted = await readHostedText(page);
      if (expected.customText) {
        if (pageHasCustomText(hosted, expected.customText).found) break;
      } else if (hostedPriceVisible(hosted, expected.amount)) {
        break;
      }
      await delay(500);
    }
    const seen = pageHasCustomText(hosted, expected.customText);
    if (expected.customText && !seen.found) failures.push('hosted-page-missing-custom-text');
    if (!expected.customText && !hostedPriceVisible(hosted, expected.amount)) failures.push('hosted-page-missing-price');
    const png = path.join(dir, `${shotName}.png`);
    await page.screenshot({ path: png, fullPage: false });
    await fsp.writeFile(path.join(dir, `${shotName}.txt`), [
      `session=${session.id}`,
      `mode=${session.mode}`,
      `livemode=${session.livemode}`,
      `amount=${price.unit_amount}`,
      `currency=${price.currency}`,
      `interval=${price.recurring?.interval || ''}`,
      `custom_text=${session.custom_text?.submit?.message || ''}`,
      `hosted_has_custom_text=${seen.found}`,
      seen.empty ? 'hosted_custom_text=absent' : '',
    ].filter(Boolean).join('\n'));
    if (failures.length) {
      throw new Error(`${shotName} failed: ${failures.join(', ')}`);
    }
    result = `${shotName} ok session=${session.id} mode=${session.mode} livemode=false amount=${price.unit_amount} currency=${price.currency} custom_text=${JSON.stringify(session.custom_text?.submit?.message || '')} hosted_has_custom_text=${seen.found} screenshot=${path.relative(repoRoot, png)}`;
  } catch (err) {
    trialError = err;
  } finally {
    const sessionId = session?.id || (String(payload.id || '').startsWith('cs_test_') ? payload.id : '');
    if (sessionId) {
      try { await stripe.checkout.sessions.expire(sessionId); } catch (err) {
        stripeErrors.push(`expire failed: ${redact(err.message)}`);
      }
    }
    const customerId = typeof session?.customer === 'string' ? session.customer : session?.customer?.id;
    if (customerId) {
      try { await stripe.customers.del(customerId); } catch (err) {
        stripeErrors.push(`delete customer failed: ${redact(err.message)}`);
      }
    }
  }
  const problems = [trialError && redact(trialError.message), ...stripeErrors].filter(Boolean);
  if (problems.length) throw new Error(problems.join('; '));
  return result;
}

function checkoutSkipReason(state) {
  if (stripeMode() !== 'test') return 'STRIPE_SECRET_KEY absent';
  if (state?.stripe !== 'test') return 'server was not started with a test-mode key';
  return 'STRIPE_SECRET_KEY absent';
}

async function drivePremium(state) {
  if (!shouldOpenCheckout(state)) {
    const lines = [];
    const session = await browserFor(state);
    try {
      for (const plan of ['premium', 'premium-annual']) {
        const expected = TEST_PRICES[plan];
        await session.page.goto(`${state.baseUrl}/pricing`, { waitUntil: 'domcontentloaded' });
        await session.page.locator('#billing-toggle').waitFor({ state: 'visible' });
        if (plan === 'premium-annual') await session.page.getByRole('button', { name: /^Yearly/ }).click();
        await session.page.getByRole('link', { name: 'Start the 14-day trial' }).click();
        await session.page.locator('#reg-email').waitFor();
        await session.page.locator('#reg-email').fill(`qa-${plan}-${state.id}@verify.fitmunch.invalid`);
        await session.page.locator('#register-btn').click();
        await session.page.waitForFunction((label) => {
          const panel = document.querySelector('#panel-review');
          const price = document.querySelector('#review-price');
          return panel && panel.classList.contains('active') && (price?.textContent || '').replace(/\s+/g, ' ').trim() === label;
        }, expected.label);
        const price = (await session.page.locator('#review-price').innerText()).replace(/\s+/g, ' ').trim();
        const today = (await session.page.locator('#review-today').innerText()).replace(/\s+/g, ' ').trim();
        if (price !== expected.label) throw new Error(`${plan} review price read "${price}"`);
        if (today !== 'A$0') throw new Error(`${plan} review today read "${today}"`);
        await shot(session.page, state.dir, `review-${plan}`);
        lines.push(`${plan} review ok price="${price}" today="${today}" checkout UNPROVEN (${checkoutSkipReason(state)})`);
      }
    } finally {
      await session.browser.close();
    }
    return lines.join('\n');
  }
  const lines = [];
  for (const plan of ['premium', 'premium-annual']) {
    const expected = TEST_PRICES[plan];
    const session = await browserFor(state);
    try {
      await session.page.goto(`${state.baseUrl}/pricing`, { waitUntil: 'domcontentloaded' });
      await session.page.locator('#billing-toggle').waitFor({ state: 'visible' });
      if (plan === 'premium-annual') await session.page.getByRole('button', { name: /^Yearly/ }).click();
      await session.page.getByRole('link', { name: 'Start the 14-day trial' }).click();
      await session.page.locator('#reg-email').fill(`qa-${plan}-${state.id}@verify.fitmunch.invalid`);
      await session.page.locator('#register-btn').click();
      await session.page.waitForFunction((label) => {
        const panel = document.querySelector('#panel-review');
        const price = document.querySelector('#review-price');
        return panel && panel.classList.contains('active') && (price?.textContent || '').replace(/\s+/g, ' ').trim() === label;
      }, expected.label);
      await shot(session.page, state.dir, `review-${plan}`);
      const captured = await capturePost(session.page, '/api/quick-checkout', async () => {
        await session.page.locator('#review-confirm').click();
      });
      lines.push(await finishCheckout({
        page: session.page,
        dir: state.dir,
        captured,
        expected,
        shotName: `checkout-${plan}`,
      }));
    } finally {
      await session.browser.close();
    }
  }
  return lines.join('\n');
}

async function driveCoach(state) {
  const openCheckout = shouldOpenCheckout(state);
  const session = await browserFor(state);
  const lines = [];
  try {
    await session.page.goto(`${state.baseUrl}/for-pts.html#coach`, { waitUntil: 'domcontentloaded' });
    await session.page.getByRole('heading', { name: 'FitMunch Coach' }).waitFor();
    const body = (await session.page.locator('#coach').innerText()).replace(/\s+/g, ' ');
    if (!body.includes('A$39') || !body.includes('A$79')) throw new Error('Coach page did not show A$39 and A$79');
    await shot(session.page, state.dir, 'coach-plans');
    for (const plan of ['coach-39', 'coach-79']) {
      await session.page.locator(`a[href="/login.html?plan=${plan}#register"]`).click();
      await session.page.locator('#register-btn').waitFor();
      const label = (await session.page.locator('#register-btn').innerText()).trim();
      if (label !== 'Start Coach trial') throw new Error(`${plan} button read "${label}"`);
      await shot(session.page, state.dir, `coach-${plan}-form`);
      if (!openCheckout) {
        lines.push(`${plan} form ok button="${label}" checkout UNPROVEN (${checkoutSkipReason(state)})`);
        await session.page.goto(`${state.baseUrl}/for-pts.html#coach`, { waitUntil: 'domcontentloaded' });
        continue;
      }
      await session.page.locator('#reg-name').fill('QA Coach');
      await session.page.locator('#reg-email').fill(`qa-${plan}-${state.id}@verify.fitmunch.invalid`);
      await session.page.locator('#reg-password').fill(qaPassword());
      const captured = await capturePost(session.page, '/api/coach/checkout', async () => {
        await session.page.locator('#register-btn').click();
      });
      lines.push(await finishCheckout({
        page: session.page,
        dir: state.dir,
        captured,
        expected: TEST_PRICES[plan],
        shotName: `checkout-${plan}`,
      }));
      await session.page.goto(`${state.baseUrl}/for-pts.html#coach`, { waitUntil: 'domcontentloaded' });
    }
  } finally {
    await session.browser.close();
  }
  return lines.join('\n');
}

const DRIVERS = {
  home: driveHome,
  account: driveAccount,
  pricing: drivePricing,
  'promise-rows': drivePromiseRows,
  'premium-checkout': drivePremium,
  'coach-checkout': driveCoach,
};

async function drive(feature, explicit, sink = null) {
  const { state } = await doctor(explicit);
  const names = feature ? [feature] : FEATURES;
  for (const name of names) {
    if (!DRIVERS[name]) throw new Error(`Unknown feature "${name}". Use one of: ${FEATURES.join(', ')}`);
  }
  const lines = [];
  for (const name of names) {
    try {
      const line = await DRIVERS[name](state);
      lines.push(line);
      if (sink) sink.push(line);
      await note(state, line);
    } catch (err) {
      const fail = `FAIL ${name}: ${redact(err.message)}`;
      lines.push(fail);
      if (sink) sink.push(fail);
      await note(state, fail);
      throw err;
    }
  }
  return lines.join('\n');
}

async function cleanupRun(state) {
  if (state?.pid && isOurServer(state)) {
    try {
      process.kill(state.pid, 'SIGTERM');
    } catch {
    }
    const deadline = Date.now() + 5000;
    while (pidAlive(state.pid) && Date.now() < deadline) await delay(100);
    if (pidAlive(state.pid) && isOurServer(state)) {
      try {
        process.kill(state.pid, 'SIGKILL');
      } catch {
      }
    }
  }
  await stopPostgres(state);
  if (state?.dir) {
    const logFile = path.join(state.dir, 'server.log');
    try {
      const raw = await fsp.readFile(logFile, 'utf8');
      const clean = redact(raw);
      if (clean !== raw) await fsp.writeFile(logFile, clean);
    } catch {
    }
  }
  if (state?.pgData) {
    await fsp.rm(path.dirname(state.pgData), { recursive: true, force: true }).catch(() => {});
  }
}

async function listRuns() {
  let names = [];
  try { names = await fsp.readdir(evidenceRoot); } catch { return []; }
  const runs = [];
  for (const name of names) {
    if (name === 'latest') continue;
    const file = path.join(evidenceRoot, name, 'run.json');
    if (!fs.existsSync(file)) continue;
    try { runs.push(await readJson(file)); } catch { continue; }
  }
  return runs;
}

async function reapDeadRuns() {
  for (const state of await listRuns()) {
    if (isOurServer(state)) continue;
    await stopPostgres(state);
    if (state.pgData) await fsp.rm(path.dirname(state.pgData), { recursive: true, force: true }).catch(() => {});
  }
}

let activeState = null;
function installSignalCleanup() {
  const stop = () => {
    const state = activeState;
    activeState = null;
    const finish = state ? cleanupRun(state) : Promise.resolve();
    finish.finally(() => process.exit(130));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

async function note(state, line) {
  if (!state?.dir) return;
  await fsp.mkdir(state.dir, { recursive: true });
  await fsp.appendFile(path.join(state.dir, 'report.txt'), `${line}\n`);
}

async function cleanupOne(state) {
  await cleanupRun(state);
  const still = state?.dir && fs.existsSync(state.dir);
  if (still) await note(state, `cleanup ok run=${state.id} evidence=kept`);
  process.stdout.write(`cleanup ok run=${state.id} evidence=${still ? 'kept' : 'MISSING'}\n`);
  if (!still) throw new Error('Cleanup removed the evidence directory.');
  return state;
}

async function cleanup(explicit) {
  if (explicit) return cleanupOne(await loadRun(explicit));
  const runs = await listRuns();
  if (!runs.length) throw new Error('No verification run. Launch one first.');
  for (const state of runs) await cleanupOne(state);
  return runs.at(-1);
}

function selfCheck() {
  const failures = [];
  const expect = (cond, label) => { if (!cond) failures.push(label); };
  const testKey = brandMode('sk', 'test') + 'abc';
  const liveKey = brandMode('sk', 'live') + 'abc';
  const restrictedKey = brandMode('rk', 'live') + 'abc';
  expect(stripeMode({ STRIPE_SECRET_KEY: '' }) === 'absent', 'absent');
  expect(stripeMode({}) === 'absent', 'missing');
  expect(stripeMode({ STRIPE_SECRET_KEY: testKey }) === 'test', 'test');
  expect(stripeMode({ STRIPE_SECRET_KEY: liveKey }) === 'refuse', 'live');
  expect(stripeMode({ STRIPE_SECRET_KEY: restrictedKey }) === 'refuse', 'restricted');
  expect(checkoutDecision('absent') === 'skip', 'skip');
  expect(checkoutDecision('test') === 'run', 'run');
  expect(checkoutDecision('refuse') === 'refuse', 'refuse');
  const secret = brandMode('sk', 'test') + 'fakeforredact';
  const liveSample = brandMode('sk', 'live') + 'fakeforredact';
  const hidden = redact(`boom ${secret} ${liveSample}`, { STRIPE_SECRET_KEY: secret });
  expect(!hidden.includes(secret) && !hidden.includes('fakeforredact'), 'redact');
  const tails = redact([
    brandMode('sk', 'test') + 'fakepart1_part2',
    brandMode('sk', 'live') + 'abc-def',
    'KEY_' + brandMode('sk', 'test') + 'xyz987',
  ].join(' '), {});
  expect(!/part1|abc-def|xyz987/.test(tails), 'redact-tail');
  const src = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  for (const mode of ['live', 'test']) {
    const re = new RegExp('\\b(?:sk|rk|pk)_' + mode + '_([A-Za-z0-9]{8,})', 'g');
    expect([...src.matchAll(re)].length === 0, 'no-key-literal-' + mode);
  }
  expect(hidden.includes('[redacted]'), 'redact-marker');
  const hosted = redact('nav https://checkout.stripe.com/c/pay/cs_test_secretvalue');
  expect(!hosted.includes('checkout.stripe.com') && !hosted.includes('secretvalue'), 'redact-url');
  const good = judgeSession({
    id: 'cs_test_123',
    livemode: false,
    mode: 'setup',
    currency: 'aud',
    metadata: { priceId: TEST_PRICES.premium.id },
    custom_text: { submit: { message: TEST_PRICES.premium.customText } },
  }, {
    id: TEST_PRICES.premium.id,
    unit_amount: 1999,
    currency: 'aud',
    livemode: false,
    recurring: { interval: 'month' },
  }, TEST_PRICES.premium);
  expect(good.length === 0, `judge-good:${good.join(',')}`);
  const live = judgeSession({ livemode: true, mode: 'setup', currency: 'aud', metadata: { priceId: TEST_PRICES.premium.id }, custom_text: { submit: { message: TEST_PRICES.premium.customText } } }, { unit_amount: 1999, currency: 'aud', livemode: false, recurring: { interval: 'month' } }, TEST_PRICES.premium);
  expect(live.includes('livemode'), 'judge-live');
  const coach = judgeSession({
    livemode: false,
    mode: 'subscription',
    currency: 'aud',
    metadata: { priceId: TEST_PRICES['coach-39'].id },
    custom_text: null,
  }, {
    unit_amount: 3900,
    currency: 'aud',
    livemode: false,
    recurring: { interval: 'month' },
  }, TEST_PRICES['coach-39']);
  expect(coach.length === 0, `judge-coach:${coach.join(',')}`);
  expect(pageHasCustomText(`Pay now. ${TEST_PRICES.premium.customText}`, TEST_PRICES.premium.customText).found, 'page-text');
  expect(pageHasCustomText('A$39.00 per month', '').empty, 'page-empty');
  expect(PROMISE_ROWS.length === 13, 'promise-count');
  expect(PROMISE_ROWS[0][2] === 'A$19.99 a month', 'promise-monthly');
  expect(PROMISE_ROWS[0][3] === 'A$39 a month' && PROMISE_ROWS[0][4] === 'A$79 a month', 'promise-coach');
  if (failures.length) throw new Error(`self-check failed: ${failures.join('; ')}`);
  return 'self-check ok';
}

function printHelp() {
  process.stdout.write([
    'node .cursor/skills/verify-fitmunch/scripts/verify.mjs <command>',
    '  run              launch, doctor, drive every feature, cleanup',
    '  launch           start an isolated Postgres and the FitMunch server',
    '  doctor           check the latest run',
    '  drive [feature]  drive one feature, or all of them',
    '  cleanup          stop the server and Postgres this run started',
    '  self-check       check Stripe guards without a server',
    '  --allow-unproven still prints checkout UNPROVEN and does not fail the exit for a missing key',
    `features: ${FEATURES.join(', ')}`,
    '',
  ].join('\n'));
}

async function main() {
  const allowUnproven = process.argv.includes('--allow-unproven');
  const positional = process.argv.slice(2).filter((arg) => arg !== '--allow-unproven');
  const [command = 'run', arg] = positional;
  if (command === '--help' || command === 'help') {
    printHelp();
    return;
  }
  installSignalCleanup();
  if (command === 'self-check') {
    process.stdout.write(`${selfCheck()}\n`);
    return;
  }
  const mode = stripeMode();
  if ((command === 'launch' || command === 'drive' || command === 'run') && checkoutDecision(mode) === 'refuse') {
    process.stderr.write('stripe: refused. STRIPE_SECRET_KEY must be unset or start with the test prefix. No Stripe call was made.\n');
    process.exit(2);
  }
  if (command === 'launch') {
    const state = await launch();
    const line = `launch ok run=${state.id} base=${state.baseUrl} stripe=${state.stripe}`;
    await note(state, line);
    activeState = null;
    process.stdout.write(`${line}\n`);
    return;
  }
  if (command === 'doctor') {
    const { state, health } = await doctor(arg);
    const line = `doctor ok run=${state.id} base=${state.baseUrl} pid=${state.pid} stripe=${state.stripe} service=${health.service}`;
    await note(state, line);
    process.stdout.write(`${line}\n`);
    return;
  }
  if (command === 'drive') {
    const text = await drive(arg, process.env.FM_VERIFY_RUN);
    process.stdout.write(`${text}\n`);
    const touchesCheckout = !arg || arg === 'premium-checkout' || arg === 'coach-checkout';
    if (touchesCheckout && stripeMode() !== 'test') {
      process.stdout.write('checkout UNPROVEN (STRIPE_SECRET_KEY absent)\n');
      if (!allowUnproven) process.exitCode = 1;
    }
    return;
  }
  if (command === 'cleanup') {
    await cleanup(arg);
    return;
  }
  if (command !== 'run') {
    printHelp();
    process.exit(2);
  }
  let state = null;
  const lines = [];
  try {
    lines.push(selfCheck());
    state = await launch();
    lines.push(`launch ok run=${state.id} base=${state.baseUrl} stripe=${state.stripe}`);
    await doctor(state.id);
    lines.push(`doctor ok run=${state.id} base=${state.baseUrl} pid=${state.pid} stripe=${state.stripe}`);
    await drive(undefined, state.id, lines);
  } catch (err) {
    if (!lines.some((line) => String(line).startsWith('FAIL'))) lines.push(`FAIL ${redact(err.message)}`);
    process.stderr.write(`${redact(err.stack || err.message)}\n`);
    process.exitCode = err.code === 'STRIPE_REFUSED' ? 2 : 1;
  } finally {
    activeState = null;
    if (state) {
      const dir = state.dir;
      await cleanupRun(state);
      const report = path.join(dir, 'report.txt');
      lines.push('cleanup ok');
      await fsp.writeFile(report, `${lines.join('\n')}\n`).catch(() => {});
      const kept = fs.existsSync(dir) && fs.existsSync(report);
      lines[lines.length - 1] = `cleanup ok evidence=${kept ? path.relative(repoRoot, dir) : 'MISSING'}`;
      if (!kept) process.exitCode = 1;
      if (state.stripe !== 'test') {
        lines.push('checkout UNPROVEN (STRIPE_SECRET_KEY absent)');
        if (!allowUnproven) process.exitCode = process.exitCode || 1;
      }
      if (kept) await fsp.writeFile(report, `${lines.join('\n')}\n`).catch(() => {});
    }
    if (lines.length) process.stdout.write(`${lines.join('\n')}\n`);
  }
}

main().catch((err) => {
  process.stderr.write(`${redact(err.stack || err.message)}\n`);
  process.exit(1);
});
