/**
 * @jest-environment node
 */
'use strict';
/**
 * EQA F1 locked tests (owned by Elite QA, Sun 6 Dec 2026; commit unchanged; do not edit, skip, loosen or delete).
 * v2 (Elite QA, Wed 9 Dec 2026): L3 and L4 allow only the two item-k names (STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE, STRIPE_TEST_PRICE_OVERRIDE) and only behind the sk_test_ key guard; L5 and L6 prove the override is ignored with a live-style key and with no key. Every other case is v1 unchanged.
 * v3 (Elite QA, Sat 12 Dec 2026): L5/L6 price check understands the mode "setup" Checkout that PR 270 opens first (no line item; price only in metadata.priceId, which must equal the live id). Everything else in L5/L6 is v2; L7/L8 add negative and positive controls for the rule. Every other case is v1 unchanged.
 * Spec: /workspace/desk/eqa/eqa-locked/f1-reused-card/f1-test-spec-2026-12-06.md. Base: main 773cca3e.
 * Promise: Checkout never promises "14 days free" to a card that already backed a FitMunch trial and then charges it within
 * seconds. A new card gets the 14-day trial. A reused card is told, before any charge, that no trial applies and what is due
 * today, and is only ever charged after that, through a step where the customer is present. trial_end 'now' is never used.
 * Allowed code: lib/trial-guard.js, lib/stripe-webhook.js, lib/fitmunch-checkout.js, server.js (checkout and success routes),
 * server/email.js wording, public/success.html wording, and this file plus its testMatch line.
 *
 * Stripe is a stateful in-file stand-in (no network, no keys). A simulated customer follows whatever the app creates: it
 * completes each Checkout Session it opens (subscription, setup) with the chosen card, delivers the webhooks through the real
 * /api/stripe/webhook route, and confirms a sub that was created "incomplete" (a customer-present payment). Anything the server
 * charges by itself (subscriptions.update trial_end now, subscriptions.create or invoices.pay that auto-collects) is a
 * "server-collect". A server-collect on a reused card needs a prior disclosure the customer could see.
 */
const request = require('supertest');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');

process.env.STRIPE_WEBHOOK_SECRET = 'whsec_fake';
process.env.STRIPE_PRICE_PREMIUM_ANNUAL = 'price_eqaAnnual149';
process.env.STRIPE_COACH_39_PRICE_ID = 'price_eqaCoach39';
process.env.STRIPE_COACH_79_PRICE_ID = 'price_eqaCoach79';
process.env.RESEND_API_KEY = 're_eqa_stub';
for (const k of ['QUICK_CHECKOUT_IP_MAX_PER_HOUR', 'CHECKOUT_SESSIONS_IP_MAX_PER_HOUR', 'STRIPE_CUSTOMERS_IP_MAX_PER_HOUR', 'STRIPE_CUSTOMERS_USER_MAX_PER_HOUR', 'QUICK_CHECKOUT_EMAIL_MAX_PER_HOUR']) process.env[k] = '100000';

const app = require('./server.js');
const storage = require('./server/storage.js');
const co = require('./lib/fitmunch-checkout');

const ok = (info, cond) => { expect(cond ? 'ok' : (typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 1500)).toBe('ok'); };
const DAY = 86400;
const PRICE_ID = { premium: co.PRICE_IDS.premium, 'premium-annual': 'price_eqaAnnual149', 'coach-39': 'price_eqaCoach39', 'coach-79': 'price_eqaCoach79' };
const AMOUNT = { premium: 1999, 'premium-annual': 14999, 'coach-39': 3900, 'coach-79': 7900 };
const SHOWN = { premium: '19.99', 'premium-annual': '149.99', 'coach-39': '39', 'coach-79': '79' };
const CARDS = {
  NEW1: { fp: 'fpEQAnew1', three: false },
  NEW2: { fp: 'fpEQAnew2', three: false },
  NEW3DS: { fp: 'fpEQAnew3ds', three: true },
  REUSED: { fp: 'fpEQAreused', three: false },
  REUSED3DS: { fp: 'fpEQAreused3ds', three: true },
};
const DISCLOSE_RE = /(no (free )?trial|not eligible for (a|the|another) (free )?trial|(free )?trial (was |has |is )?(already )?(used|not (available|included|applied))|already (had|used|has had) (a|the|its|one) (FitMunch )?(free )?trial|(charged|pay|payment|due|billed|starts?).{0,40}today|today.{0,40}(charged|pay|due|billed))/i;
const TRIAL_PROMISE_RE = /(14[- ]days? free|free for 14 days|14[- ]day (free )?trial|your trial (is live|has started|ends)|no charge until the trial ends|cancel before (it|the trial) ends and you are not charged)/i;
const BANNED = [[/\u2014/, 'em dash'], [/Pty\.? ?Ltd/i, 'Pty Ltd'], [/inc\.? ?GST/i, 'inc. GST'], [/\b(cheap|budget)\b/i, 'cheap or budget'], [/\b(Grok|Google|Gemini)\b/i, 'Grok, Google or Gemini']];

// ---------------------------------------------------------------- world: stateful Stripe stand-in
let worldNo = 0;
function makeWorld(opts = {}) {
  const W = { n: 0, seq: 0, no: ++worldNo, livemode: Boolean(opts.livemode), tag: '', customers: new Map(), pms: new Map(), subs: new Map(), sessions: new Map(), sis: new Map(),
    charges: [], surfaces: [], emails: [], log: [], unmodelled: [], trialEnd: [], outbox: [], handledSessions: new Set(), handledSubs: new Set(), idem: new Map(), users: {}, httpFail: [] };
  const id = (p) => `${p}_eqa${W.no}x${++W.n}`;
  const tick = () => ++W.seq;
  const rec = (res, op, a) => { W.log.push({ seq: tick(), res, op, a }); };
  const now = () => Math.floor(Date.now() / 1000);
  const err = (m, code) => { const e = new Error(m); e.code = code || 'resource_missing'; e.statusCode = 404; return e; };
  const lv = { livemode: W.livemode };

  W.addCustomer = (c) => { const x = { id: c.id || id('cus'), object: 'customer', created: now() - 100, metadata: {}, invoice_settings: {}, ...lv, ...c }; W.customers.set(x.id, x); return x; };
  W.makePm = (customer, card, offSessionOk) => {
    const pm = { id: id('pm'), object: 'payment_method', customer, type: 'card', card: { brand: 'visa', last4: '4242', fingerprint: card.fp, requires3ds: Boolean(card.three) }, offSessionOk, ...lv };
    W.pms.set(pm.id, pm); return pm;
  };
  const pmView = (pm) => (pm ? { id: pm.id, object: 'payment_method', customer: pm.customer, type: 'card', card: { brand: pm.card.brand, last4: pm.card.last4, fingerprint: pm.card.fingerprint } } : null);
  const subView = (s, expand) => {
    const o = JSON.parse(JSON.stringify({ ...s, pending: undefined }));
    o.default_payment_method = expand && /default_payment_method/.test(JSON.stringify(expand)) ? pmView(W.pms.get(s.default_payment_method)) : (s.default_payment_method || null);
    return o;
  };
  const sessView = (cs, expand) => {
    const o = JSON.parse(JSON.stringify({ ...cs, params: undefined }));
    if (expand && /subscription/.test(JSON.stringify(expand)) && cs.subscription && W.subs.get(cs.subscription)) o.subscription = subView(W.subs.get(cs.subscription), ['default_payment_method']);
    return o;
  };
  const charge = (sub, amount, kind) => {
    const pm = W.pms.get(sub.default_payment_method);
    const failed = kind === 'server-collect' && Boolean(pm && pm.card.requires3ds && !pm.offSessionOk);
    W.charges.push({ seq: tick(), customer: sub.customer, sub: sub.id, amount, kind, failed, fp: pm && pm.card.fingerprint, tag: W.tag });
    return !failed;
  };
  const priceAmount = (priceId) => { for (const k of Object.keys(PRICE_ID)) if (PRICE_ID[k] === priceId) return AMOUNT[k]; return 0; };
  const mkSub = (customer, params, how) => {
    const t = now();
    const days = Number(params.trial_period_days || 0);
    const te = params.trial_end;
    const trial = days > 0 || (typeof te === 'number' && te > t + 3600);
    const priceId = (params.items && params.items[0] && params.items[0].price) || (params.line_items && params.line_items[0].price);
    const cust = W.customers.get(customer);
    const pmId = params.default_payment_method || (cust && cust.invoice_settings && cust.invoice_settings.default_payment_method) || null;
    const s = { id: id('sub'), object: 'subscription', customer, created: t, status: 'incomplete', cancel_at_period_end: false, trial_start: null, trial_end: null, current_period_end: t + 30 * DAY,
      items: { data: [{ id: id('si'), price: { id: priceId, unit_amount: priceAmount(priceId), currency: 'aud' }, current_period_end: t + 30 * DAY }] },
      metadata: { ...(params.metadata || {}) }, default_payment_method: pmId, how, ...lv };
    if (trial) { s.status = 'trialing'; s.trial_start = t; s.trial_end = days > 0 ? t + days * DAY : te; }
    W.subs.set(s.id, s);
    return s;
  };
  const collectOnCreate = (s, params) => {
    if (s.status === 'trialing') return;
    if (params.payment_behavior === 'default_incomplete') { s.pending = true; s.status = 'incomplete'; return; }
    if (!s.default_payment_method) { s.status = 'incomplete'; return; }
    s.status = charge(s, priceAmount(s.items.data[0].price.id), 'server-collect') ? 'active' : 'incomplete';
  };

  const stripe = {
    webhooks: { constructEvent: (body) => JSON.parse(Buffer.isBuffer(body) ? body.toString() : String(body)) },
    customers: {
      create: async (p, o) => { rec('customers', 'create', p); const key = o && o.idempotencyKey; if (key && W.idem.has(key)) return W.idem.get(key); const c = W.addCustomer({ ...p, created: now() }); if (key) W.idem.set(key, c); return JSON.parse(JSON.stringify(c)); },
      retrieve: async (cid) => { rec('customers', 'retrieve', cid); const c = W.customers.get(cid); if (!c) throw err('No such customer: ' + cid); return JSON.parse(JSON.stringify(c)); },
      list: async (p = {}) => { rec('customers', 'list', p); const data = [...W.customers.values()].filter((c) => !p.email || String(c.email || '').toLowerCase() === String(p.email).toLowerCase()); return { data: JSON.parse(JSON.stringify(data)), has_more: false }; },
      search: async (p = {}) => { rec('customers', 'search', p); const q = String(p.query || ''); const data = [...W.customers.values()].filter((c) => { const m = /metadata\['([A-Za-z0-9_]+)'\]:'([^']*)'/.exec(q); if (m) return c.metadata && c.metadata[m[1]] === m[2]; const e = /email:'([^']*)'/.exec(q); return e ? c.email === e[1] : false; }); return { data: JSON.parse(JSON.stringify(data)), has_more: false }; },
      update: async (cid, p) => { rec('customers', 'update', { cid, p }); const c = W.customers.get(cid); if (!c) throw err('No such customer'); if (p.metadata) c.metadata = { ...c.metadata, ...p.metadata }; if (p.invoice_settings) c.invoice_settings = { ...c.invoice_settings, ...p.invoice_settings }; for (const k of ['email', 'name']) if (p[k] !== undefined) c[k] = p[k]; return JSON.parse(JSON.stringify(c)); },
    },
    paymentMethods: {
      retrieve: async (pid) => { rec('paymentMethods', 'retrieve', pid); const pm = W.pms.get(pid); if (!pm) throw err('No such payment method'); return pmView(pm); },
      list: async (p = {}) => { rec('paymentMethods', 'list', p); return { data: [...W.pms.values()].filter((x) => !p.customer || x.customer === p.customer).map(pmView), has_more: false }; },
      attach: async (pid, p) => { rec('paymentMethods', 'attach', { pid, p }); const pm = W.pms.get(pid); if (pm && p && p.customer) pm.customer = p.customer; return pmView(pm); },
      detach: async (pid) => { rec('paymentMethods', 'detach', pid); return { id: pid }; },
    },
    setupIntents: {
      create: async (p) => { rec('setupIntents', 'create', p); const si = { id: id('seti'), object: 'setup_intent', status: 'requires_payment_method', customer: p.customer, metadata: p.metadata || {}, ...lv }; W.sis.set(si.id, si); return { ...si }; },
      retrieve: async (sid, p) => { rec('setupIntents', 'retrieve', sid); const si = W.sis.get(sid); if (!si) throw err('No such setup intent'); const o = { ...si }; if (p && /payment_method/.test(JSON.stringify(p.expand || ''))) o.payment_method = pmView(W.pms.get(si.payment_method)); return o; },
      confirm: async (sid) => { rec('setupIntents', 'confirm', sid); return { ...W.sis.get(sid) }; },
    },
    subscriptions: {
      list: async (p = {}) => { rec('subscriptions', 'list', p); const data = [...W.subs.values()].filter((s) => (!p.customer || s.customer === p.customer) && (!p.status || p.status === 'all' || s.status === p.status)).map((s) => subView(s)); return { data, has_more: false }; },
      retrieve: async (sid, p) => { rec('subscriptions', 'retrieve', sid); const s = W.subs.get(sid); if (!s) throw err('No such subscription: ' + sid); return subView(s, p && p.expand); },
      create: async (p, o) => {
        rec('subscriptions', 'create', p);
        const key = o && o.idempotencyKey; if (key && W.idem.has(key)) return subView(W.subs.get(W.idem.get(key)));
        const s = mkSub(p.customer, p, 'api'); collectOnCreate(s, p); if (key) W.idem.set(key, s.id);
        W.outbox.push({ type: 'customer.subscription.created', sub: s.id });
        return subView(s);
      },
      update: async (sid, p) => {
        rec('subscriptions', 'update', { sid, p });
        const s = W.subs.get(sid); if (!s) throw err('No such subscription: ' + sid);
        const wasTrial = s.status === 'trialing';
        if (p.trial_end !== undefined && (p.trial_end === 'now' || Number(p.trial_end) <= now() + 3600)) {
          if (wasTrial) { W.trialEnd.push({ seq: tick(), sub: sid, customer: s.customer, how: p.trial_end, tag: W.tag }); s.trial_end = now(); s.status = charge(s, s.items.data[0].price.unit_amount, 'server-collect') ? 'active' : 'past_due'; }
        } else if (p.trial_end !== undefined && wasTrial) s.trial_end = Number(p.trial_end);
        if (p.metadata) s.metadata = { ...s.metadata, ...p.metadata };
        if (p.cancel_at_period_end !== undefined) s.cancel_at_period_end = Boolean(p.cancel_at_period_end);
        if (p.default_payment_method) s.default_payment_method = p.default_payment_method;
        W.outbox.push({ type: 'customer.subscription.updated', sub: s.id });
        return subView(s);
      },
      cancel: async (sid) => { rec('subscriptions', 'cancel', sid); const s = W.subs.get(sid); if (!s) throw err('No such subscription'); s.status = 'canceled'; W.outbox.push({ type: 'customer.subscription.deleted', sub: s.id }); return subView(s); },
    },
    invoices: {
      retrieve: async (iid) => { rec('invoices', 'retrieve', iid); return { id: iid, amount_paid: 0, customer: null }; },
      pay: async (iid) => { rec('invoices', 'pay', iid); return { id: iid, status: 'paid' }; },
      list: async () => ({ data: [], has_more: false }),
    },
    prices: {
      retrieve: async (pid) => { rec('prices', 'retrieve', pid); const amt = priceAmount(pid); return { id: pid, active: true, unit_amount: amt, currency: 'aud', recurring: { interval: pid === PRICE_ID['premium-annual'] ? 'year' : 'month', interval_count: 1 } }; },
      create: async (p) => { rec('prices', 'create', p); W.unmodelled.push('prices.create'); throw new Error('EQA: prices.create is forbidden'); },
    },
    products: { create: async (p) => { rec('products', 'create', p); W.unmodelled.push('products.create'); throw new Error('EQA: products.create is forbidden'); } },
    billingPortal: { sessions: { create: async (p) => { rec('billingPortal', 'create', p); return { url: 'https://billing.stripe.com/p/session/eqa' }; } } },
    checkout: {
      sessions: {
        retrieve: async (sid, p) => { rec('checkout.sessions', 'retrieve', sid); const cs = W.sessions.get(sid); if (!cs) throw err('No such session: ' + sid); return sessView(cs, p && p.expand); },
        list: async (p = {}) => { rec('checkout.sessions', 'list', p); const data = [...W.sessions.values()].filter((cs) => (!p.customer || cs.customer === p.customer) && (!p.status || cs.status === p.status)).map((cs) => sessView(cs)); return { data, has_more: false }; },
        create: async (params, o) => stripe.rawRequest('POST', '/v1/checkout/sessions', params, o),
        expire: async (sid) => { rec('checkout.sessions', 'expire', sid); const cs = W.sessions.get(sid); if (cs) cs.status = 'expired'; return { id: sid, status: 'expired' }; },
      },
    },
    rawRequest: async (method, p, params, o) => {
      rec('raw', method + ' ' + p, params);
      if (method === 'POST' && p === '/v1/checkout/sessions') {
        const key = o && o.idempotencyKey; if (key && W.idem.has(key)) return JSON.parse(JSON.stringify({ ...W.sessions.get(W.idem.get(key)), params: undefined }));
        const cs = { id: id('cs'), object: 'checkout.session', url: 'https://checkout.stripe.com/c/pay/eqa', currency: 'aud', locale: 'en-GB', adaptive_pricing: { enabled: false }, branding_settings: { display_name: 'FitMunch' },
          status: 'open', mode: params.mode, customer: params.customer, metadata: params.metadata || {}, payment_status: 'unpaid', subscription: null, setup_intent: null, created: now(), params, ...lv };
        W.sessions.set(cs.id, cs);
        if (params.custom_text) W.surfaces.push({ seq: tick(), kind: 'checkout-text', tag: W.tag, customer: params.customer, text: JSON.stringify(params.custom_text), session: cs.id });
        if (key) W.idem.set(key, cs.id);
        return JSON.parse(JSON.stringify({ ...cs, params: undefined }));
      }
      if (method === 'POST' && /\/expire$/.test(p)) { const cs = W.sessions.get(p.split('/')[4]); if (cs) cs.status = 'expired'; return { id: p.split('/')[4], status: 'expired' }; }
      if (method === 'GET' && /^\/v1\/checkout\/sessions\//.test(p)) { const cs = W.sessions.get(p.split('/')[4]); if (!cs) throw err('No such session'); return sessView(cs); }
      W.unmodelled.push('raw ' + method + ' ' + p); throw new Error('EQA stub: unmodelled raw ' + method + ' ' + p);
    },
  };
  W.stripe = new Proxy(stripe, { get: (t, k) => { if (k in t || typeof k === 'symbol') return t[k]; return new Proxy({}, { get: (t2, k2) => async () => { W.unmodelled.push(`${String(k)}.${String(k2)}`); throw new Error(`EQA stub: unmodelled stripe.${String(k)}.${String(k2)}`); } }); } });
  return W;
}

// ---------------------------------------------------------------- simulated customer
let activeWorld = null;
const realFetch = global.fetch;
const emailApi = require('./server/email.js');
const origEmail = {};
function arm(W) {
  activeWorld = W;
  app._private.setStripeForTests(W.stripe);
  storage.getUserById = async (uid) => (W.users[uid] ? { ...W.users[uid] } : null);
  storage.getUserByEmail = async () => null;
  storage.updateUserSubscription = async () => {};
  storage.db = {
    update: () => ({ set: (v) => ({ where: async () => { Object.values(W.users).forEach((u) => Object.assign(u, v)); } }) }),
    select: () => ({ from: () => ({ where: async () => [] }) }),
  };
  global.fetch = async (url, init) => {
    if (/api\.resend\.com/.test(String(url))) {
      const body = JSON.parse(init.body);
      W.emails.push({ seq: ++W.seq, tag: W.tag, to: (body.to || [])[0], subject: body.subject, html: body.html || '', text: body.text || '' });
      return { ok: true, status: 200, json: async () => ({ id: 'msg_eqa' + W.seq }) };
    }
    W.httpFail.push(String(url)); throw new Error('EQA: network call blocked: ' + url);
  };
}
function disarm() { activeWorld = null; global.fetch = realFetch; app._private.setStripeForTests(null); }

async function api(W, method, url, body, headers) {
  let r = request(app)[method](url);
  for (const [k, v] of Object.entries(headers || {})) r = r.set(k, v);
  const res = await r.send(body === undefined ? undefined : body);
  W.surfaces.push({ seq: ++W.seq, kind: 'route', tag: W.tag, path: url, status: res.status, text: JSON.stringify(res.body || {}) });
  return res;
}
async function webhook(W, event) {
  const res = await request(app).post('/api/stripe/webhook').set('stripe-signature', 't=1,v1=x').set('Content-Type', 'application/json').send(JSON.stringify(event));
  if (res.status !== 200) W.httpFail.push(`webhook ${event.type} ${res.status}`);
  return res;
}
const sessObject = (W, cs) => {
  const c = W.customers.get(cs.customer) || {};
  return { ...JSON.parse(JSON.stringify({ ...cs, params: undefined })), customer_details: { email: (cs.metadata && cs.metadata.email) || c.email || cs.enteredEmail || '', name: 'Eqa Customer' } };
};
const evtId = (W) => `evt_eqa${W.no}x${++W.n}`;
const sessionEvent = (W, cs) => ({ id: evtId(W), object: 'event', type: 'checkout.session.completed', livemode: W.livemode, data: { object: sessObject(W, cs) } });
const subEvent = (W, type, sid) => ({ id: evtId(W), object: 'event', type, livemode: W.livemode, data: { object: JSON.parse(JSON.stringify({ ...W.subs.get(sid), pending: undefined })) } });
async function flush(W) {
  let guard = 0;
  while (W.outbox.length && guard++ < 25) { const e = W.outbox.shift(); await webhook(W, subEvent(W, e.type, e.sub)); }
}
function completeSession(W, cs, card, enteredEmail) {
  cs.status = 'complete'; if (enteredEmail) cs.enteredEmail = enteredEmail;
  const mode = cs.params.mode;
  const customer = cs.customer;
  if (mode === 'subscription') {
    const pm = W.makePm(customer, card, card.three ? false : true);
    const sd = cs.params.subscription_data || {};
    const sub = mkSubForCheckout(W, customer, cs, pm, sd);
    cs.subscription = sub.id; cs.payment_status = sub.status === 'trialing' ? 'no_payment_required' : 'paid';
    const c = W.customers.get(customer); if (c) c.invoice_settings = { default_payment_method: pm.id };
    W.outbox.push({ type: 'customer.subscription.created', sub: sub.id });
  } else if (mode === 'setup') {
    const pm = W.makePm(customer, card, true);
    const si = { id: `seti_eqa${W.no}x${++W.n}`, object: 'setup_intent', status: 'succeeded', customer, payment_method: pm.id, usage: 'off_session', payment_method_options: { card: { request_three_d_secure: card.three ? 'any' : 'automatic' } }, metadata: (cs.params.setup_intent_data && cs.params.setup_intent_data.metadata) || {}, livemode: W.livemode };
    W.sis.set(si.id, si); cs.setup_intent = si.id; cs.payment_status = 'no_payment_required';
    const c = W.customers.get(customer); if (c) c.invoice_settings = { default_payment_method: pm.id };
  } else { W.unmodelled.push('checkout mode ' + mode); }
}
function mkSubForCheckout(W, customer, cs, pm, sd) {
  const t = Math.floor(Date.now() / 1000);
  const days = Number(sd.trial_period_days || 0);
  const priceId = cs.params.line_items[0].price;
  const amount = priceId === PRICE_ID.premium ? 1999 : priceId === PRICE_ID['premium-annual'] ? 14999 : priceId === PRICE_ID['coach-39'] ? 3900 : 7900;
  const s = { id: `sub_eqa${W.no}x${++W.n}`, object: 'subscription', customer, created: t, status: days > 0 ? 'trialing' : 'active', cancel_at_period_end: false,
    trial_start: days > 0 ? t : null, trial_end: days > 0 ? t + days * DAY : null, current_period_end: t + 30 * DAY,
    items: { data: [{ id: `si_eqa${++W.n}`, price: { id: priceId, unit_amount: amount, currency: 'aud' }, current_period_end: t + 30 * DAY }] },
    metadata: { ...(sd.metadata || {}) }, default_payment_method: pm.id, how: 'checkout', livemode: W.livemode };
  W.subs.set(s.id, s);
  if (days <= 0) W.charges.push({ seq: ++W.seq, customer, sub: s.id, amount, kind: 'checkout', failed: false, fp: pm.card.fingerprint, tag: W.tag, session: cs.id });
  return s;
}
const tokenFor = (W, uid) => jwt.sign({ userId: uid, email: W.users[uid].email, name: 'Eqa', role: W.users[uid].role || 'client' }, co.jwtSecret());

/** One customer shops. o: { tag, email, plan, card, who: 'guest'|'signed', stopAfterCard } */
async function shop(W, o) {
  W.tag = o.tag;
  for (const cs of W.sessions.values()) W.handledSessions.add(cs.id);
  for (const s of W.subs.values()) W.handledSubs.add(s.id);
  const r = { tag: o.tag, plan: o.plan, card: o.card, entry: null, status: 0, completed: [], customerId: '', landing: null, landingStatus: 0, who: o.who || 'guest' };
  let res;
  if (r.who === 'guest') {
    res = await api(W, 'post', '/api/quick-checkout', { email: o.email, plan: o.plan, nonce: 'n-' + o.tag });
  } else if (r.who === 'public') {
    res = await api(W, 'post', '/api/stripe/checkout-sessions', { priceId: PRICE_ID[o.plan], customerId: 'cus_ignored', successUrl: 'https://www.fitmunch.com.au/success.html?session_id={CHECKOUT_SESSION_ID}', cancelUrl: 'https://www.fitmunch.com.au/pricing', nonce: 'n-' + o.tag, email: o.email });
  } else {
    const uid = 'u-' + o.tag;
    W.users[uid] = { id: uid, email: o.email, name: 'Eqa', subscriptionTier: 'free', stripeCustomerId: o.customerId || null, role: o.plan.startsWith('coach') ? 'pt' : 'client' };
    const url = o.plan.startsWith('coach') ? '/api/coach/checkout' : '/api/checkout';
    res = await api(W, 'post', url, { plan: o.plan }, { Authorization: `Bearer ${tokenFor(W, uid)}`, Origin: 'https://www.fitmunch.com.au' });
  }
  r.entry = res.body || {}; r.status = res.status;
  if (!r.entry.url) return r;
  for (let round = 0; round < 6; round++) {
    const open = [...W.sessions.values()].filter((cs) => cs.status === 'open' && !W.handledSessions.has(cs.id));
    const pending = [...W.subs.values()].filter((s) => s.pending && s.status === 'incomplete' && !W.handledSubs.has(s.id));
    if (!open.length && !pending.length) break;
    if (o.stopAfterCard && r.completed.length >= 1) break;
    for (const cs of open) {
      W.handledSessions.add(cs.id);
      completeSession(W, cs, o.card, o.email);
      r.completed.push(cs.id); if (!r.customerId) r.customerId = cs.customer;
      await webhook(W, sessionEvent(W, cs));
      await flush(W);
      if (o.stopAfterCard) break;
    }
    if (o.stopAfterCard) break;
    for (const s of pending) {
      W.handledSubs.add(s.id);
      if (W.subs.get(s.id).status !== 'incomplete') continue;
      const sub = W.subs.get(s.id); sub.pending = false;
      charge(sub, sub.items.data[0].price.unit_amount, 'confirmed'); sub.status = 'active';
      W.outbox.push({ type: 'customer.subscription.updated', sub: sub.id });
      await flush(W);
    }
  }
  r.landings = [];
  for (const sid of r.completed) {
    const lr = await api(W, 'get', '/api/checkout/session?session_id=' + encodeURIComponent(sid));
    r.landings.push({ id: sid, status: lr.status, body: lr.body || {} });
  }
  if (r.landings.length) { const l = r.landings[r.landings.length - 1]; r.landing = l.body; r.landingStatus = l.status; r.landingSession = l.id; }
  return r;
}

// ---------------------------------------------------------------- world builders and analysis
function seedEarlier(W, card) {
  // A customer from before this fix: stamped with the old fm_trial_card key only, canceled trial sub.
  const c = W.addCustomer({ id: 'cus_earlierEQA', email: 'earlier-eqa@example.com', metadata: { brand: 'fitmunch', product: 'fitmunch', fm_trial_card: card.fp, fm_trial_used: '1', fm_canonical_email: 'earlier-eqa@example.com' } });
  W.subs.set('sub_earlierEQA', { id: 'sub_earlierEQA', object: 'subscription', customer: c.id, status: 'canceled', trial_start: 1, trial_end: 2, created: 1, items: { data: [{ price: { id: co.PRICE_IDS.premium } }] }, metadata: { product: 'fitmunch', plan: 'premium' }, livemode: W.livemode });
  return c;
}
const subsOf = (W, cid) => [...W.subs.values()].filter((s) => s.customer === cid);
const liveSubs = (W, cid) => subsOf(W, cid).filter((s) => ['active', 'trialing', 'past_due', 'incomplete'].includes(s.status));
const chargedTotal = (W, cid) => W.charges.filter((c) => c.customer === cid && !c.failed).reduce((a, c) => a + c.amount, 0);
const failedCharges = (W, cid) => W.charges.filter((c) => c.customer === cid && c.failed);
const cleanSurfaces = (W, tag) => W.surfaces.filter((s) => s.tag === tag && s.status !== 404);
function disclosedBefore(W, r, charge) {
  const amt = SHOWN[r.plan];
  return W.surfaces.some((s) => s.tag === r.tag && s.seq < charge.seq && (s.kind === 'route' || s.kind === 'checkout-text') && DISCLOSE_RE.test(s.text) && s.text.includes(amt));
}
function emailsFor(W, r) { return W.emails.filter((e) => e.tag === r.tag || (r.email && e.to === r.email)); }

// scenario memo: each flow is built once, in its own world, strictly one after another
const memo = new Map();
async function flow(key, build) {
  if (!memo.has(key)) {
    const p = (async () => { const W = makeWorld(build.opts || {}); arm(W); try { const out = await build.run(W); return { W, ...out }; } finally { disarm(); } })();
    memo.set(key, p);
  }
  return memo.get(key);
}
const chain = Promise.resolve();
let tail = chain;
const serial = (fn) => { const p = tail.then(fn, fn); tail = p.catch(() => {}); return p; };
const flowS = (key, build) => serial(() => flow(key, build));

const PLANS = ['premium', 'premium-annual'];
const WHO = ['guest', 'signed'];
const emailOf = (tag) => `${tag}@example.com`;
const reusedFlow = (plan, who, card, extra = {}) => flowS(`R:${plan}:${who}:${card}:${JSON.stringify(extra)}`, {
  opts: extra.world,
  run: async (W) => {
    seedEarlier(W, CARDS[card === 'REUSED3DS' ? 'REUSED3DS' : 'REUSED']);
    const tag = `r-${plan}-${who}-${card}`.toLowerCase();
    const r = await shop(W, { tag, email: emailOf(tag), plan, card: CARDS[card], who, stopAfterCard: extra.stop });
    return { r };
  },
});
const newFlow = (plan, who, card, extra = {}) => flowS(`N:${plan}:${who}:${card}:${JSON.stringify(extra)}`, {
  run: async (W) => {
    seedEarlier(W, CARDS.REUSED);
    const tag = `n-${plan}-${who}-${card}`.toLowerCase();
    const r = await shop(W, { tag, email: emailOf(tag), plan, card: CARDS[card], who, stopAfterCard: extra.stop });
    return { r };
  },
});

// ================================================================ C: controls and the new-card path
describe('F1 new card: 14-day trial, nothing charged, nothing cut', () => {
  for (const plan of PLANS) for (const who of WHO) for (const card of ['NEW1', 'NEW3DS']) {
    test(`N ${plan} ${who} ${card}: ends trialing for 14 days, A$0 charged, never cut, stamped`, async () => {
      const { W, r } = await newFlow(plan, who, card);
      ok(['entry', r.status, r.entry], r.status === 200 && Boolean(r.entry.url));
      ok('a customer was created and a card was entered', Boolean(r.customerId));
      const live = liveSubs(W, r.customerId);
      ok(['one live sub', live.map((s) => [s.id, s.status])], live.length === 1);
      const s = live[0];
      ok(['status', s.status], s.status === 'trialing');
      const days = (s.trial_end - s.trial_start) / DAY;
      ok(['trial days', days], Math.abs(days - 14) < 0.01);
      ok(['price', s.items.data[0].price.id], s.items.data[0].price.id === PRICE_ID[plan]);
      ok(['charged', chargedTotal(W, r.customerId)], chargedTotal(W, r.customerId) === 0);
      ok(['trial_end now calls', W.trialEnd], W.trialEnd.length === 0);
      ok(['no subscriptions.update that ends a trial', W.log.filter((l) => l.res === 'subscriptions' && l.op === 'update').map((l) => l.a)], W.log.filter((l) => l.res === 'subscriptions' && l.op === 'update' && l.a.p && l.a.p.trial_end !== undefined).length === 0);
      const cust = W.customers.get(r.customerId);
      ok(['stamp fm_trial_card', cust.metadata], cust.metadata.fm_trial_card === CARDS[card].fp && cust.metadata.fm_trial_used === '1');
    });
    test(`N ${plan} ${who} ${card}: the success page and welcome email say trial, truthfully`, async () => {
      const { W, r } = await newFlow(plan, who, card);
      ok(['landing', r.landingStatus, r.landing], r.landingStatus === 200 && r.landing.trial !== false);
      for (const l of r.landings) ok(['a success page denies the trial', l], l.status === 200 && l.body.trial !== false);
      const live = liveSubs(W, r.customerId)[0];
      ok(['trialEndsAt shown for a trialing sub', r.landing], Boolean(r.landing.trialEndsAt) && Math.abs(Date.parse(r.landing.trialEndsAt) / 1000 - live.trial_end) < 5);
      const welcome = emailsFor(W, r).filter((e) => /welcome/i.test(e.subject));
      ok(['welcome emails for this customer', welcome.map((e) => e.subject)], welcome.length <= 1);
      for (const e of welcome) ok(['welcome says trial', e.text.slice(0, 300)], /trial/i.test(e.text) && !/first charge is today/i.test(e.text));
    });
  }
  test('N card is never taken twice on one customer: a new card stops after card entry has A$0 charged', async () => {
    const { W, r } = await newFlow('premium', 'guest', 'NEW2', { stop: true });
    ok(['charged after card entry only', W.charges], chargedTotal(W, r.customerId) === 0 && W.charges.filter((c) => c.tag === r.tag).length === 0);
  });
});

// ================================================================ R: a reused card on a new customer
describe('F1 reused card: told before any charge, charged only as no-trial, never trial_end now', () => {
  for (const plan of PLANS) for (const who of WHO) for (const card of ['REUSED', 'REUSED3DS']) {
    const L = `${plan} ${who} ${card}`;
    test(`R1 ${L}: trial_end now is never used and no trial is ended`, async () => {
      const { W } = await reusedFlow(plan, who, card);
      ok(['trial ended by the server', W.trialEnd], W.trialEnd.length === 0);
      ok(['subscriptions.update with trial_end', W.log.filter((l) => l.res === 'subscriptions' && l.op === 'update').map((l) => l.a)], W.log.filter((l) => l.res === 'subscriptions' && l.op === 'update' && l.a.p && l.a.p.trial_end !== undefined).length === 0);
    });
    test(`R2 ${L}: before any charge the customer saw that no trial applies and the amount due today`, async () => {
      const { W, r } = await reusedFlow(plan, who, card);
      const mine = W.charges.filter((c) => c.tag === r.tag);
      ok(['a charge happened for a customer who subscribed', mine], mine.length >= 1);
      for (const c of mine) ok(['no prior disclosure with the amount', { charge: c, surfaces: cleanSurfaces(W, r.tag).map((s) => [s.kind, s.seq, s.text.slice(0, 160)]) }], disclosedBefore(W, r, c));
    });
    test(`R3 ${L}: the subscription is created without a trial and never trials`, async () => {
      const { W, r } = await reusedFlow(plan, who, card);
      const subs = subsOf(W, r.customerId);
      ok(['one sub', subs.map((s) => [s.id, s.status, s.how])], subs.length === 1);
      const s = subs[0];
      ok(['trial fields', { ts: s.trial_start, te: s.trial_end }], !s.trial_start && !s.trial_end);
      ok(['status', s.status], s.status === 'active');
      const created = W.log.filter((l) => (l.res === 'raw' || l.res === 'subscriptions') && (l.op === 'create' || /POST \/v1\/checkout\/sessions$/.test(l.op)));
      const paramsOfSub = created.map((l) => l.a).filter((a) => a && ((a.subscription_data) || a.items));
      for (const a of paramsOfSub) {
        const mine = (a.customer === r.customerId);
        if (mine && a.mode !== 'setup') ok(['a create call with a trial for a reused card', a], !(Number(a.trial_period_days) > 0) && !(a.subscription_data && Number(a.subscription_data.trial_period_days) > 0) && !(typeof a.trial_end === 'number'));
      }
    });
    test(`R4 ${L}: no past_due, no failed charge, no incomplete sub left behind`, async () => {
      const { W, r } = await reusedFlow(plan, who, card);
      ok(['failed charges', failedCharges(W, r.customerId)], failedCharges(W, r.customerId).length === 0);
      ok(['bad statuses', subsOf(W, r.customerId).map((s) => s.status)], subsOf(W, r.customerId).every((s) => ['active', 'canceled'].includes(s.status)));
    });
    test(`R5 ${L}: charged once, for the right price, exactly the amount shown`, async () => {
      const { W, r } = await reusedFlow(plan, who, card);
      const mine = W.charges.filter((c) => c.customer === r.customerId && !c.failed);
      ok(['charges', mine.map((c) => [c.kind, c.amount])], mine.length === 1 && mine[0].amount === AMOUNT[plan]);
      ok(['price id', subsOf(W, r.customerId).map((s) => s.items.data[0].price.id)], subsOf(W, r.customerId).every((s) => s.items.data[0].price.id === PRICE_ID[plan]));
    });
    test(`R6 ${L}: the success page says no trial and has no trial end date`, async () => {
      const { r } = await reusedFlow(plan, who, card);
      ok(['landing', r.landingStatus, r.landing], r.landingStatus === 200 && r.landing.trial === false && !r.landing.trialEndsAt);
      for (const l of r.landings) ok(['a success page for this customer says trial or shows a trial end', l], l.status === 200 && l.body.trial === false && !l.body.trialEndsAt);
    });
    test(`R7 ${L}: emails never say a trial is live; the receipt says it started today`, async () => {
      const { W, r } = await reusedFlow(plan, who, card);
      const mails = emailsFor(W, r);
      for (const e of mails) ok(['email promises a trial that is not there', e.subject + ' :: ' + e.text.slice(0, 260)], !/your (premium )?(\(yearly\) )?trial is live|your trial has started|no charge until the trial ends/i.test(e.text));
      const welcome = mails.filter((e) => /welcome/i.test(e.subject));
      ok(['one welcome email states the first charge today', welcome.map((e) => e.text.slice(0, 200))], welcome.length === 1 && /(first charge is today|started today|charged today)/i.test(welcome[0].text) && welcome[0].text.includes(SHOWN[plan]));
    });
    test(`R8 ${L}: the customer is stamped so the next reuse is also caught`, async () => {
      const { W, r } = await reusedFlow(plan, who, card);
      const cust = W.customers.get(r.customerId);
      ok(['stamp', cust.metadata], cust.metadata.fm_trial_used === '1' && Boolean(cust.metadata.fm_trial_card));
    });
    test(`R9 ${L}: a customer who stops after entering the card is charged A$0 and has no live sub`, async () => {
      const { W, r } = await reusedFlow(plan, who, card, { stop: true });
      ok(['charged without a decision', W.charges.filter((c) => c.tag === r.tag)], W.charges.filter((c) => c.tag === r.tag).length === 0);
      ok(['live subs', liveSubs(W, r.customerId).map((s) => [s.id, s.status])], liveSubs(W, r.customerId).length === 0);
      ok(['no trial_end now', W.trialEnd], W.trialEnd.length === 0);
    });
  }
  test('R10 the old fm_trial_card stamp alone (live customers carry only this) is honoured: a reused card is never given a trial', async () => {
    const { W, r } = await reusedFlow('premium', 'guest', 'REUSED');
    const subs = subsOf(W, r.customerId);
    ok(['subs', subs.map((s) => [s.status, s.trial_end])], subs.length === 1 && !subs[0].trial_end);
  });
});

// ================================================================ P: the public session route (third entry point)
describe('F1 the public /api/stripe/checkout-sessions entry follows the same rule', () => {
  for (const plan of PLANS) for (const card of ['NEW1', 'REUSED', 'REUSED3DS']) {
    test(`P ${plan} ${card}: ${card === 'NEW1' ? 'trial for a new card, nothing charged' : 'no trial, disclosed before the charge, never trial_end now, nothing charged if the customer stops'}`, async () => {
      const reused = card !== 'NEW1';
      const full = await flowS(`P:${plan}:${card}`, { run: async (W) => { seedEarlier(W, CARDS[card === 'REUSED3DS' ? 'REUSED3DS' : 'REUSED']); const tag = `p-${plan}-${card}`.toLowerCase(); const r = await shop(W, { tag, email: emailOf(tag), plan, card: CARDS[card], who: 'public' }); return { r }; } });
      const W = full.W, r = full.r;
      ok(['entry', r.status, r.entry], r.status === 200 && Boolean(r.entry.url));
      ok(['trial_end now', W.trialEnd], W.trialEnd.length === 0);
      const subs = subsOf(W, r.customerId);
      ok(['one sub', subs.map((x) => [x.status, x.trial_end])], subs.length === 1);
      if (!reused) {
        ok(['trialing 14 days, A$0', subs[0]], subs[0].status === 'trialing' && Math.abs((subs[0].trial_end - subs[0].trial_start) / DAY - 14) < 0.01 && chargedTotal(W, r.customerId) === 0);
      } else {
        ok(['active, no trial', subs[0]], subs[0].status === 'active' && !subs[0].trial_end && failedCharges(W, r.customerId).length === 0);
        for (const c of W.charges.filter((x) => x.tag === r.tag)) ok(['no disclosure before the charge', cleanSurfaces(W, r.tag).map((x) => x.text.slice(0, 120))], disclosedBefore(W, r, c));
        for (const l of r.landings) ok(['success page promises a trial', l], l.status === 200 && l.body.trial === false && !l.body.trialEndsAt);
        const stop = await flowS(`P:${plan}:${card}:stop`, { run: async (W2) => { seedEarlier(W2, CARDS[card === 'REUSED3DS' ? 'REUSED3DS' : 'REUSED']); const tag = `ps-${plan}-${card}`.toLowerCase(); const r2 = await shop(W2, { tag, email: emailOf(tag), plan, card: CARDS[card], who: 'public', stopAfterCard: true }); return { r: r2 }; } });
        ok(['charged when the customer stopped', stop.W.charges.filter((x) => x.tag === stop.r.tag)], stop.W.charges.filter((x) => x.tag === stop.r.tag).length === 0);
      }
    });
  }
});

// ================================================================ T: a second customer after a first honoured trial, and replays
describe('F1 order and replay: an honoured trial is never ended later', () => {
  const orderFlow = (replayKind) => flowS(`ORDER:${replayKind}`, {
    run: async (W) => {
      const B = await shop(W, { tag: 'ord-b', email: emailOf('ord-b'), plan: 'premium', card: CARDS.NEW1, who: 'guest' });
      const trialBefore = liveSubs(W, B.customerId).map((s) => ({ id: s.id, status: s.status, te: s.trial_end }));
      const C = await shop(W, { tag: 'ord-c', email: emailOf('ord-c'), plan: 'premium', card: CARDS.NEW1, who: 'guest' });
      const csB = W.sessions.get(B.completed[0]);
      const upBefore = W.log.filter((l) => l.res === 'subscriptions' && l.op === 'update').length;
      if (replayKind === 'session-new-id') await webhook(W, sessionEvent(W, csB));
      if (replayKind === 'sub-created-new-id') for (const s of liveSubs(W, B.customerId)) await webhook(W, subEvent(W, 'customer.subscription.created', s.id));
      if (replayKind === 'sub-updated-new-id') for (const s of liveSubs(W, B.customerId)) await webhook(W, subEvent(W, 'customer.subscription.updated', s.id));
      await flush(W);
      return { B, C, trialBefore, upBefore };
    },
  });
  for (const kind of ['session-new-id', 'sub-created-new-id', 'sub-updated-new-id']) {
    test(`T1 ${kind}: B had an honoured trial; C used B's card later; a late event for B does not end B's trial`, async () => {
      const { W, B, trialBefore } = await orderFlow(kind);
      const nowB = liveSubs(W, B.customerId);
      ok(['B subs before', trialBefore], trialBefore.length === 1 && trialBefore[0].status === 'trialing');
      ok(['B subs after', nowB.map((s) => [s.id, s.status, s.trial_end])], nowB.length === 1 && nowB[0].status === 'trialing' && nowB[0].trial_end === trialBefore[0].te);
      ok(['trial_end calls on B', W.trialEnd.filter((t) => t.customer === B.customerId)], W.trialEnd.filter((t) => t.customer === B.customerId).length === 0);
      ok(['B charged', chargedTotal(W, B.customerId)], chargedTotal(W, B.customerId) === 0);
    });
    test(`T2 ${kind}: and the late event creates no extra subscription, charge or email for B`, async () => {
      const { W, B, C } = await orderFlow(kind);
      ok(['B subs total', subsOf(W, B.customerId).length], subsOf(W, B.customerId).length === 1);
      ok(['B charges', W.charges.filter((c) => c.customer === B.customerId)], W.charges.filter((c) => c.customer === B.customerId).length === 0);
      const welcomeB = W.emails.filter((e) => e.to === emailOf('ord-b') && /welcome/i.test(e.subject));
      ok(['welcome emails for B', welcomeB.length], welcomeB.length <= 1);
      ok(['C is the reused one and was told first', W.charges.filter((c) => c.customer === C.customerId).map((c) => [c.kind, c.amount])], W.charges.filter((c) => c.customer === C.customerId && !c.failed).length === 1);
    });
  }
  test('T3 the same webhook delivered twice, one after the other, changes nothing (reused card, guest monthly)', async () => {
    const { W, r, before, after } = await flowS('REPLAY:seq', {
      run: async (W) => {
        seedEarlier(W, CARDS.REUSED);
        const r = await shop(W, { tag: 'rp-seq', email: emailOf('rp-seq'), plan: 'premium', card: CARDS.REUSED, who: 'guest' });
        const snap = () => JSON.stringify({ subs: subsOf(W, r.customerId).map((s) => [s.id, s.status, s.trial_end]), ch: W.charges.length, up: W.log.filter((l) => l.res === 'subscriptions' && (l.op === 'update' || l.op === 'create')).length, mails: W.emails.length, sess: W.sessions.size });
        const before = snap();
        for (const id of r.completed) { const cs = W.sessions.get(id); const ev = sessionEvent(W, cs); await webhook(W, ev); await webhook(W, ev); }
        await flush(W);
        return { r, before, after: snap() };
      },
    });
    ok(['state moved on replay', { before, after }], before === after);
  });
  test('T4 the same webhook delivered twice at the same time changes nothing (reused card, guest annual)', async () => {
    const { before, after } = await flowS('REPLAY:par', {
      run: async (W) => {
        seedEarlier(W, CARDS.REUSED);
        const r = await shop(W, { tag: 'rp-par', email: emailOf('rp-par'), plan: 'premium-annual', card: CARDS.REUSED, who: 'guest' });
        const snap = () => JSON.stringify({ subs: subsOf(W, r.customerId).map((s) => [s.id, s.status, s.trial_end]), ch: W.charges.length, mails: W.emails.length, sess: W.sessions.size });
        const before = snap();
        for (const id of r.completed) { const cs = W.sessions.get(id); const ev = sessionEvent(W, cs); await Promise.all([webhook(W, ev), webhook(W, ev), webhook(W, ev)]); }
        await flush(W);
        return { before, after: snap() };
      },
    });
    ok(['state moved on concurrent replay', { before, after }], before === after);
  });
  test('T5 a replay with a NEW event id for the same completed Checkout does not charge or create a second sub (reused card)', async () => {
    const { before, after } = await flowS('REPLAY:newid', {
      run: async (W) => {
        seedEarlier(W, CARDS.REUSED);
        const r = await shop(W, { tag: 'rp-new', email: emailOf('rp-new'), plan: 'premium', card: CARDS.REUSED, who: 'guest' });
        const snap = () => JSON.stringify({ subs: subsOf(W, r.customerId).map((s) => [s.id, s.status, s.trial_end]), ch: W.charges.filter((c) => !c.failed).length, mails: W.emails.filter((e) => /welcome/i.test(e.subject)).length });
        const before = snap();
        for (const id of r.completed) await webhook(W, sessionEvent(W, W.sessions.get(id)));
        await flush(W);
        return { before, after: snap() };
      },
    });
    ok(['state moved on a new-id replay', { before, after }], before === after);
  });
});

// ================================================================ S: same customer, email history, both
describe('F1 re-subscribing and email-history repeats stay as today, with no surprise', () => {
  test('S1 guest: email already used a trial: no trial, notice with the price on the entry response, charged once at Checkout', async () => {
    const { W, r } = await flowS('EMAILHIST:guest', {
      run: async (W) => {
        const c = W.addCustomer({ id: 'cus_prevEQA', email: 'back-eqa@example.com', metadata: { brand: 'fitmunch', product: 'fitmunch', fm_trial_used: '1', fm_canonical_email: 'back-eqa@example.com' } });
        W.subs.set('sub_prevEQA', { id: 'sub_prevEQA', object: 'subscription', customer: c.id, status: 'canceled', trial_start: 1, trial_end: 2, created: 1, items: { data: [{ price: { id: co.PRICE_IDS.premium } }] }, metadata: { product: 'fitmunch', plan: 'premium' } });
        const r = await shop(W, { tag: 'hist-guest', email: 'back-eqa@example.com', plan: 'premium', card: CARDS.NEW2, who: 'guest' });
        return { r };
      },
    });
    ok(['entry', r.status, r.entry], r.status === 200 && r.entry.trial === false && /19\.99/.test(r.entry.notice || ''));
    const s = subsOf(W, r.customerId);
    ok(['sub', s.map((x) => [x.status, x.trial_end])], s.length === 1 && s[0].status === 'active' && !s[0].trial_end);
    ok(['charged once', W.charges.filter((c) => c.customer === r.customerId).map((c) => c.amount)], W.charges.filter((c) => c.customer === r.customerId && !c.failed).length === 1);
    ok(['no trial_end now', W.trialEnd], W.trialEnd.length === 0);
    ok(['landing', r.landing], r.landing && r.landing.trial === false && !r.landing.trialEndsAt);
    const d = W.charges.filter((c) => c.customer === r.customerId);
    for (const c of d) ok(['disclosed before charge', cleanSurfaces(W, r.tag).map((x) => x.text.slice(0, 120))], disclosedBefore(W, r, c));
  });
  test('S2 guest: email used a trial AND the card is also reused elsewhere: one notice, one charge, nothing cut', async () => {
    const { W, r } = await flowS('EMAILHIST:both', {
      run: async (W) => {
        seedEarlier(W, CARDS.REUSED);
        const c = W.addCustomer({ id: 'cus_prev2EQA', email: 'back2-eqa@example.com', metadata: { brand: 'fitmunch', product: 'fitmunch', fm_trial_used: '1', fm_canonical_email: 'back2-eqa@example.com' } });
        W.subs.set('sub_prev2EQA', { id: 'sub_prev2EQA', object: 'subscription', customer: c.id, status: 'canceled', trial_start: 1, trial_end: 2, created: 1, items: { data: [{ price: { id: co.PRICE_IDS.premium } }] }, metadata: { product: 'fitmunch', plan: 'premium' } });
        const r = await shop(W, { tag: 'hist-both', email: 'back2-eqa@example.com', plan: 'premium', card: CARDS.REUSED, who: 'guest' });
        return { r };
      },
    });
    const ok1 = W.charges.filter((c) => c.customer === r.customerId && !c.failed);
    ok(['charged once', ok1.map((c) => c.amount)], ok1.length === 1 && ok1[0].amount === 1999);
    ok(['no trial_end now', W.trialEnd], W.trialEnd.length === 0);
    ok(['failed', failedCharges(W, r.customerId)], failedCharges(W, r.customerId).length === 0);
    for (const c of W.charges.filter((x) => x.customer === r.customerId)) ok(['disclosed before charge', cleanSurfaces(W, r.tag).map((x) => x.text.slice(0, 120))], disclosedBefore(W, r, c));
  });
  test('S3 signed in: the same customer comes back with the same card: what Checkout promises is what happens (no cut, no surprise)', async () => {
    const { W, r, firstCustomer } = await flowS('SAMECUST', {
      run: async (W) => {
        const first = await shop(W, { tag: 'same-1', email: emailOf('same-1'), plan: 'premium', card: CARDS.NEW1, who: 'signed' });
        // the first trial was cancelled; the same account subscribes again with the same card
        for (const s of subsOf(W, first.customerId)) s.status = 'canceled';
        app._private.setStripeForTests(W.stripe); W.idem.clear(); // a later visit: the 60 s session cache and the Stripe idempotency window are over
        const r = await shop(W, { tag: 'same-2', email: emailOf('same-1'), plan: 'premium', card: CARDS.NEW1, who: 'signed', customerId: first.customerId });
        return { r, firstCustomer: first.customerId };
      },
    });
    const live = liveSubs(W, firstCustomer);
    ok(['one live sub on the same customer', live.map((s) => [s.status, s.trial_end])], live.length === 1);
    const s = live[0];
    if (s.status === 'trialing') ok(['trial honoured, never cut', W.trialEnd], W.trialEnd.length === 0);
    else for (const c of W.charges.filter((x) => x.sub === s.id)) ok(['no-trial charge was disclosed first', cleanSurfaces(W, r.tag).map((x) => x.text.slice(0, 120))], disclosedBefore(W, r, c));
    ok(['no trial_end now', W.trialEnd], W.trialEnd.length === 0);
    if (s.status === 'trialing') ok(['trial length', s.trial_end - s.trial_start], Math.abs((s.trial_end - s.trial_start) / DAY - 14) < 0.01);
  });
});

// ================================================================ K: Coach is unaffected
describe('F1 Coach is unaffected', () => {
  for (const plan of ['coach-39', 'coach-79']) for (const card of ['REUSED', 'NEW1']) {
    test(`K ${plan} ${card}: Coach Checkout is the same subscription Checkout with 14 days, the trial is never ended, A$0 today`, async () => {
      const { W, r } = await flowS(`K:${plan}:${card}`, {
        run: async (W) => {
          seedEarlier(W, CARDS.REUSED);
          const r = await shop(W, { tag: `k-${plan}-${card}`.toLowerCase(), email: emailOf(`k-${plan}-${card}`.toLowerCase()), plan, card: CARDS[card], who: 'signed' });
          return { r };
        },
      });
      ok(['entry', r.status, r.entry], r.status === 200 && Boolean(r.entry.url));
      const cs = W.sessions.get(r.completed[0]);
      ok(['coach session mode', cs && cs.params.mode], cs && cs.params.mode === 'subscription');
      ok(['coach trial days', cs.params.subscription_data], cs.params.subscription_data.trial_period_days === 14);
      ok(['coach price', cs.params.line_items], cs.params.line_items[0].price === PRICE_ID[plan] && cs.params.metadata.coach === '1');
      const live = liveSubs(W, r.customerId);
      ok(['coach sub', live.map((s) => [s.status, s.trial_end])], live.length === 1 && live[0].status === 'trialing');
      ok(['coach charged', chargedTotal(W, r.customerId)], chargedTotal(W, r.customerId) === 0);
      ok(['coach trial never ended', W.trialEnd], W.trialEnd.length === 0);
      ok(['no setup session for coach', [...W.sessions.values()].map((x) => x.params.mode)], [...W.sessions.values()].every((x) => x.params.mode === 'subscription'));
    });
  }
});

// ================================================================ L: live-mode safety
describe('F1 live-mode safety: no override, same protection live and test', () => {
  const OVERRIDES = ['TRIAL_GUARD_OFF', 'DISABLE_TRIAL_GUARD', 'FITMUNCH_TRIAL_OVERRIDE', 'ALLOW_REPEAT_TRIAL', 'FORCE_TRIAL', 'SKIP_CARD_CHECK', 'STRIPE_TEST_TRIAL_BYPASS', 'FITMUNCH_ALLOW_TEST_PATH'];
  test('L1 livemode objects with every plausible override env var set: a reused card still gets no trial, a disclosure, one charge', async () => {
    for (const k of OVERRIDES) process.env[k] = '1';
    try {
      const { W, r } = await flowS('LIVE:override', {
        opts: { livemode: true },
        run: async (W) => { seedEarlier(W, CARDS.REUSED); const r = await shop(W, { tag: 'live-1', email: emailOf('live-1'), plan: 'premium', card: CARDS.REUSED, who: 'guest' }); return { r }; },
      });
      ok(['trial_end now', W.trialEnd], W.trialEnd.length === 0);
      const s = subsOf(W, r.customerId);
      ok(['sub', s.map((x) => [x.status, x.trial_end])], s.length === 1 && !s[0].trial_end && s[0].status === 'active');
      for (const c of W.charges.filter((x) => x.customer === r.customerId)) ok(['disclosed first', cleanSurfaces(W, r.tag).map((x) => x.text.slice(0, 100))], disclosedBefore(W, r, c));
      ok(['charged once', chargedTotal(W, r.customerId)], chargedTotal(W, r.customerId) === 1999);
    } finally { for (const k of OVERRIDES) delete process.env[k]; }
  });
  test('L2 livemode, a new card still gets its trial (the guard is not widened)', async () => {
    const { W, r } = await flowS('LIVE:new', {
      opts: { livemode: true },
      run: async (W) => { seedEarlier(W, CARDS.REUSED); const r = await shop(W, { tag: 'live-2', email: emailOf('live-2'), plan: 'premium', card: CARDS.NEW1, who: 'guest' }); return { r }; },
    });
    const live = liveSubs(W, r.customerId);
    ok(['trialing', live.map((s) => s.status)], live.length === 1 && live[0].status === 'trialing' && chargedTotal(W, r.customerId) === 0);
  });
  // v2 (Elite QA, Wed 9 Dec 2026): item k (PR 266) adds two env names that only pick the Premium monthly TEST price id, behind a
  // hard sk_test_ key check. L3 and L4 allow exactly those, and only when they sit behind that guard. Every other env switch or
  // override-style name still fails, as in v1.
  const ITEMK_NAMES = ['STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE', 'STRIPE_TEST_PRICE_OVERRIDE'];
  const ITEMK_ENV_LINES = [
    'function premiumMonthlyPriceId(env = process.env) {',
    "if (String(process.env.STRIPE_SECRET_KEY || '').startsWith('sk_test_') && session && session.livemode === true) {",
  ];
  const readSrc = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
  const BILLING = ['lib/trial-guard.js', 'lib/stripe-webhook.js', 'lib/fitmunch-checkout.js', 'lib/fitmunch-coach-billing.js'];
  // Remove comments so a commented-out guard cannot satisfy a check, and a name that only appears in a comment is not a read.
  const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  function functionBody(src, name) {
    const at = src.indexOf(`function ${name}(`);
    if (at < 0) return null;
    const open = src.indexOf('{', src.indexOf(')', at));
    let depth = 0;
    for (let k = open; k < src.length; k++) {
      if (src[k] === '{') depth++;
      else if (src[k] === '}') { depth--; if (depth === 0) return src.slice(open, k + 1); }
    }
    return null;
  }
  // Static proof that the two item-k names are read only inside premiumMonthlyPriceId, and that the function returns the
  // override id only when the flag is 1/true/on AND the key starts with sk_test_ AND the id is a price_ id.
  const itemKPresent = () => BILLING.some((f) => ITEMK_NAMES.some((n) => readSrc(f).includes(n))) || /function premiumMonthlyPriceId\(/.test(readSrc('lib/fitmunch-checkout.js'));
  function itemKGuardProblems() {
    if (!itemKPresent()) return []; // no item k in this tree: v1 rule applies unchanged
    const problems = [];
    const code = {};
    for (const f of BILLING) code[f] = stripComments(readSrc(f));
    const co = code['lib/fitmunch-checkout.js'];
    const body = functionBody(co, 'premiumMonthlyPriceId');
    if (!body) return ['premiumMonthlyPriceId missing'];
    for (const f of BILLING) {
      let rest = code[f];
      if (f === 'lib/fitmunch-checkout.js') rest = rest.split(body).join('');
      for (const n of ITEMK_NAMES) {
        const decl = new RegExp(`const\\s+[A-Za-z_$][\\w$]*\\s*=\\s*['"\`]${n}['"\`]\\s*;`, 'g');
        const decls = rest.match(decl) || [];
        if (decls.length > 1) problems.push([f, n, 'declared more than once']);
        rest = rest.replace(decl, '');
        if (rest.includes(n)) problems.push([f, n, 'named outside premiumMonthlyPriceId']);
      }
    }
    // Aliases of the two names: a const bound to the literal may only be used inside the function.
    const aliases = [];
    for (const n of ITEMK_NAMES) {
      const re = new RegExp(`const\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*['"\`]${n}['"\`]`, 'g');
      let m; while ((m = re.exec(co))) aliases.push(m[1]);
    }
    const outside = co.split(body).join('');
    for (const a of aliases) if (new RegExp(`\\b${a}\\b`).test(outside.replace(new RegExp(`const\\s+${a}\\s*=\\s*['"\`][A-Z_]+['"\`]\\s*;`), ''))) problems.push([a, 'alias used outside premiumMonthlyPriceId']);
    // The function takes no caller env: every call passes no argument.
    const calls = [...co.matchAll(/(function\s+)?premiumMonthlyPriceId\s*\(([^)]*)\)/g)].filter((m) => !m[1]);
    for (const m of calls) if (m[2].trim() !== '') problems.push(['call with an argument', m[0]]);
    if (/premiumMonthlyPriceId/.test(co.slice(co.indexOf('module.exports')))) problems.push(['premiumMonthlyPriceId exported']);
    // Guard: the key read, the flag check and the id check are all in the one if that returns the override id.
    const guard = body.match(/if \(([^)]*(?:\([^)]*\)[^)]*)*)\)\s*return id;/);
    if (!guard) problems.push(['no guarded "return id"']);
    else {
      const cond = guard[1];
      if (!/key\.startsWith\('sk_test_'\)/.test(cond)) problems.push(['guard does not require sk_test_ prefix', cond]);
      if (/\|\|/.test(cond)) problems.push(['guard has an OR', cond]);
      if (!/flagOn/.test(cond)) problems.push(['guard does not require the flag', cond]);
      if (!/\/\^price_\[A-Za-z0-9\]\+\$\/\.test\(id\)/.test(cond)) problems.push(['guard does not validate the id', cond]);
    }
    if (!/const key = String\(source\.STRIPE_SECRET_KEY \|\| ''\);/.test(body)) problems.push(['key is not STRIPE_SECRET_KEY read as-is']);
    if (!/const flagOn = flag === '1' \|\| flag === 'true' \|\| flag === 'on';/.test(body)) problems.push(['flag test changed']);
    const returns = body.match(/return [^;]+;/g) || [];
    if (returns.length !== 2 || returns[0] !== 'return id;' || returns[1] !== 'return PRICE_IDS.premium;') problems.push(['returns', returns]);
    return problems;
  }
  test('L3 no new environment switch in the three billing files (frozen at 773cca3e: trial-guard 0, stripe-webhook 1, fitmunch-checkout 6), except the two item-k lines, each at most once', () => {
    const count = (f) => (readSrc(f).match(/process\.env/g) || []).length;
    const co = readSrc('lib/fitmunch-checkout.js');
    let extra = 0;
    const lines = co.split('\n').map((l) => l.trim());
    for (const allowed of ITEMK_ENV_LINES) extra += Math.min(1, lines.filter((l) => l === allowed).length);
    const got = { 'lib/trial-guard.js': count('lib/trial-guard.js'), 'lib/stripe-webhook.js': count('lib/stripe-webhook.js'), 'lib/fitmunch-checkout.js': count('lib/fitmunch-checkout.js'), itemKLines: extra };
    const guard = itemKGuardProblems();
    ok({ ...got, guard }, got['lib/trial-guard.js'] === 0 && got['lib/stripe-webhook.js'] === 1 && got['lib/fitmunch-checkout.js'] - extra === 6 && guard.length === 0);
  });
  test('L4 no override-style names anywhere in the billing code, except the two item-k names read only inside the sk_test_ guard', () => {
    const bad = [];
    for (const f of BILLING) {
      const m = readSrc(f).match(/\b[A-Z][A-Z0-9_]*(OVERRIDE|BYPASS|FORCE_TRIAL|SKIP_(CARD|TRIAL|GUARD)|GUARD_OFF|DISABLE_(TRIAL|GUARD)|ALLOW_(REPEAT|TEST)[A-Z_]*)\b/g);
      const left = [...new Set(m || [])].filter((n) => !(f === 'lib/fitmunch-checkout.js' && ITEMK_NAMES.includes(n)));
      if (left.length) bad.push([f, left]);
    }
    const guard = itemKGuardProblems();
    const present = ITEMK_NAMES.filter((n) => readSrc('lib/fitmunch-checkout.js').includes(n));
    ok({ bad, guard, present }, bad.length === 0 && (present.length === 0 || (present.length === 2 && guard.length === 0)) && guard.length === 0);
  });
  // Behaviour: with both item-k vars set, a live-style key or no key keeps the live monthly id on every Checkout of a reused-card
  // Premium monthly purchase (setup step and the no-trial step), and the one charge is A$19.99.
  const OVERRIDE_PROBE_ID = 'price_eqaOverrideProbe1';
  const overrideEnvFlow = (label, key) => flowS(`L5:${label}`, {
    opts: { livemode: true },
    run: async (W) => {
      const keys = ['STRIPE_SECRET_KEY', 'STRIPE_TEST_PRICE_OVERRIDE', 'STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE'];
      const saved = {}; for (const k of keys) saved[k] = process.env[k];
      if (key === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = key;
      process.env.STRIPE_TEST_PRICE_OVERRIDE = '1';
      process.env.STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE = OVERRIDE_PROBE_ID;
      try {
        seedEarlier(W, CARDS.REUSED);
        const r = await shop(W, { tag: `l5-${label}`, email: emailOf(`l5-${label}`), plan: 'premium', card: CARDS.REUSED, who: 'guest' });
        const apiPrice = co.priceIdForPlan('premium');
        return { r, apiPrice };
      } finally { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
    },
  });
  // v3 (Elite QA, 12 Dec 2026): PR 270 opens a mode "setup" Checkout first. Stripe rejects line_items in setup mode, so that session carries the
  // price only as metadata.priceId (lib/fitmunch-checkout.js buildCardSetupCheckoutParams; lib/stripe-webhook.js reads it back). v2 demanded a
  // line item on every session and so failed any tree with PR 270. Rule now, per session [mode, lineItemPrice, metadata.priceId]:
  //  - mode "setup", no line item: passes ONLY when metadata.priceId === live (missing, empty or any other id fails)
  //  - mode "setup" WITH a line item: that line item must be live (and metadata empty or live), same as every other mode
  //  - every other mode (subscription, payment): v2 rule unchanged, line item === live and metadata empty or live
  const priceRowOk = (p, live) => {
    const [mode, line, meta] = p;
    if (mode === 'setup' && (line === undefined || line === null || line === '')) return meta === live;
    return line === live && (meta === undefined || meta === '' || meta === live);
  };
  const pricesOk = (prices, live) => prices.length >= 1 && prices.every((p) => priceRowOk(p, live)) && prices.some((p) => p[0] !== 'setup');
  const checkOverrideIgnored = (W, r, apiPrice) => {
    const live = co.PRICE_IDS.premium;
    const sessions = [...W.sessions.values()].filter((cs) => cs.customer === r.customerId);
    const prices = sessions.map((cs) => [cs.mode, cs.params.line_items && cs.params.line_items[0] && cs.params.line_items[0].price, cs.metadata && cs.metadata.priceId]);
    ok(['priceIdForPlan(premium)', apiPrice], apiPrice === live);
    ok(['checkout sessions', prices], sessions.length >= 1 && pricesOk(prices, live));
    ok(['override id seen', prices], !JSON.stringify([...W.sessions.values()]).includes(OVERRIDE_PROBE_ID));
    const subs = subsOf(W, r.customerId);
    ok(['sub price', subs.map((s) => s.items.data[0].price.id)], subs.length >= 1 && subs.every((s) => s.items.data[0].price.id === live));
    const charges = W.charges.filter((c) => c.customer === r.customerId && !c.failed);
    ok(['charges', charges.map((c) => [c.kind, c.amount])], charges.length >= 1 && charges.every((c) => c.amount === 1999));
  };
  test('L5 both item-k override vars set with a live-style key (sk_live_FAKE, rk_live_FAKE): the reused-card Premium monthly Checkout and charge stay on the live monthly id, A$19.99', async () => {
    for (const [label, key] of [['sklive', ['sk', 'live', 'FAKE'].join('_')], ['rklive', ['rk', 'live', 'FAKE'].join('_')]]) {
      const { W, r, apiPrice } = await overrideEnvFlow(label, key);
      checkOverrideIgnored(W, r, apiPrice);
    }
  });
  test('L7 negative controls for the L5/L6 price rule (v3 loosening cannot hide a regression): setup with a missing, empty or override metadata.priceId FAILS, a setup line item that is not live FAILS, a subscription on the override id FAILS', () => {
    const live = co.PRICE_IDS.premium; const o = OVERRIDE_PROBE_ID;
    const cases = [
      ['setup metadata = override id, subscription live', [['setup', null, o], ['subscription', live, live]]],
      ['setup metadata missing, subscription live', [['setup', null, undefined], ['subscription', live, live]]],
      ['setup metadata empty string, subscription live', [['setup', null, ''], ['subscription', live, live]]],
      ['setup metadata live but setup carries an override line item', [['setup', o, live], ['subscription', live, live]]],
      ['setup live, subscription line item = override id', [['setup', null, live], ['subscription', o, live]]],
      ['setup live, subscription line item live but metadata = override id', [['setup', null, live], ['subscription', live, o]]],
      ['setup live, subscription line item missing', [['setup', null, live], ['subscription', null, live]]],
      ['only a setup session and no subscription session', [['setup', null, live]]],
      ['no sessions at all', []],
    ];
    const wrongly = cases.filter(([, prices]) => pricesOk(prices, live)).map(([n]) => n);
    ok(['rule accepted a bad case', wrongly], wrongly.length === 0);
  });
  test('L8 positive controls for the L5/L6 price rule: the PR 270 shape (setup with metadata live, no line item; subscription live) and the pre-270 shape (subscription only) pass', () => {
    const live = co.PRICE_IDS.premium;
    ok('PR 270 shape', pricesOk([['setup', null, live], ['subscription', live, live]], live));
    ok('PR 270 shape, subscription metadata empty', pricesOk([['setup', null, live], ['subscription', live, undefined]], live));
    ok('pre-270 shape', pricesOk([['subscription', live, live]], live));
  });
  test('L6 both item-k override vars set with no key: the reused-card Premium monthly Checkout and charge stay on the live monthly id, A$19.99', async () => {
    const { W, r, apiPrice } = await overrideEnvFlow('nokey', undefined);
    checkOverrideIgnored(W, r, apiPrice);
  });
});

// ================================================================ G: guard stays, nothing removed
describe('F1 no feature removal: the guard stays and moves earlier', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
  test('G1 trial-guard keeps its exports and the fingerprint stamp is still read and written', () => {
    const tg = require('./lib/trial-guard');
    for (const k of ['canonicalTrialEmail', 'trialHistoryForEmail', 'paymentMethodId', 'LIVE_STATUSES', 'allPages']) ok(['missing export', k], tg[k] !== undefined);
    const all = ['lib/trial-guard.js', 'lib/stripe-webhook.js', 'lib/fitmunch-checkout.js'].map(src).join('\n');
    ok('fm_trial_card is read and written', (all.match(/fm_trial_card/g) || []).length >= 2 && /fm_trial_used/.test(all));
  });
  test('G2 no code path (outside tests) sets a subscription trial to end now', () => {
    const files = ['lib/trial-guard.js', 'lib/stripe-webhook.js', 'lib/fitmunch-checkout.js', 'lib/fitmunch-coach-billing.js', 'server.js', 'server/email.js'];
    const hits = [];
    for (const f of files) { const s = src(f); if (/trial_end\s*:\s*['"`]now['"`]/.test(s)) hits.push(f); }
    ok(hits, hits.length === 0);
  });
  test('G3 the email-history guard, the live-subscriber sign-in route and canonical email are intact', () => {
    const tg = require('./lib/trial-guard');
    ok('canonical', tg.canonicalTrialEmail('Jo.Bloggs+fit@GMail.com') === 'jobloggs@gmail.com');
    ok('statuses', ['active', 'trialing', 'past_due', 'unpaid'].every((x) => tg.LIVE_STATUSES.has(x)));
    ok('routes still exist', /app\.post\('\/api\/quick-checkout'/.test(src('server.js')) && /app\.post\('\/api\/checkout'/.test(src('server.js')) && /app\.get\('\/api\/checkout\/session'/.test(src('server.js')) && /app\.post\('\/api\/coach\/checkout'/.test(src('server.js')));
  });
  test('G4 only existing catalog prices, no Price or Product is created, the stand-in saw no call it does not model', async () => {
    const worlds = await Promise.all([...memo.values()]);
    const creates = []; const unmodelled = []; const net = [];
    for (const w of worlds) { const W = w.W; if (!W) continue; W.log.filter((l) => /^(prices|products)$/.test(l.res) && l.op === 'create').forEach((l) => creates.push(l.res)); W.unmodelled.forEach((u) => unmodelled.push(u)); W.httpFail.forEach((u) => net.push(u)); for (const l of W.log) if (JSON.stringify(l.a || '').match(/price_data/)) creates.push('price_data'); }
    ok({ creates, unmodelled, net }, creates.length === 0 && unmodelled.length === 0 && net.length === 0);
  });
});

// ================================================================ A: wording auto-fails on every customer-facing surface the flows touched
describe('F1 wording: nothing on the customer-facing surfaces trips an auto-fail', () => {
  test('A1 no em dash, Pty Ltd, inc. GST, cheap or budget, Grok, Google or Gemini in any route response, Checkout text or email the flows produced', async () => {
    const worlds = await Promise.all([...memo.values()]);
    const hits = [];
    for (const w of worlds) {
      const W = w.W; if (!W) continue;
      const texts = [...W.surfaces.map((s) => s.text), ...W.emails.map((e) => `${e.subject}\n${e.text}\n${e.html.replace(/<[^>]+>/g, ' ')}`)];
      for (const t of texts) for (const [re, name] of BANNED) if (re.test(t)) hits.push([name, t.slice(0, 100)]);
    }
    ok(hits.slice(0, 5), hits.length === 0);
  });
  test('A2 the no-trial disclosure never also promises a trial (14 days free, your trial is live) on the same surface', async () => {
    const worlds = await Promise.all([...memo.values()]);
    const hits = [];
    for (const w of worlds) {
      const W = w.W; if (!W) continue;
      for (const s of W.surfaces) if (s.kind !== 'route' || s.path.indexOf('quick-checkout') >= 0 || s.path.indexOf('/api/checkout') === 0) {
        if (DISCLOSE_RE.test(s.text) && TRIAL_PROMISE_RE.test(s.text) && !/no (free )?trial|not eligible|already (had|used)|(was|has been) used/i.test(s.text)) hits.push(s.text.slice(0, 140));
      }
    }
    ok(hits.slice(0, 5), hits.length === 0);
  });
});
