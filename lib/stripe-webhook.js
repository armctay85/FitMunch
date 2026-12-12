'use strict';

/**
 * FitMunch Stripe webhook dispatch.
 * Access is granted from the subscription Stripe has now, then duplicate
 * cleanup runs. A non-temporary cleanup failure is logged and does not
 * undo the grant. Callers own the HTTP status.
 */

const {
  LIVE_SUBSCRIPTION_STATUSES,
  PRICE_IDS,
  TRIAL_PERIOD_DAYS,
  checkoutSessionIsFitMunch,
  invoiceIsFitMunch,
  subscriptionMatchesAllowlist,
  subscriptionTierUpdateFromStripe,
  cancelNewerDuplicateSubscriptions,
  cancelNewerDuplicatesAcrossCustomers,
  customerStillHasLiveFitMunchSub,
  isCoachPlanName,
  createFitMunchCheckoutSession,
  buildSubscriptionCheckoutParams,
  stripeIdempotencyKey,
} = require('./fitmunch-checkout');
const {
  isTransientWebhookError,
  isStripeResourceMissing,
  retryableReadError,
  webhookErrorFields,
} = require('./webhook-error');
const { userForSubscriptionEvent } = require('./fitmunch-account-link');
const { mintGuestClaimToken, sessionLoggedInUserId, claimUrlForToken } = require('./guest-claim');
const stripeEvents = require('./stripe-events');
const { publicBaseUrl } = require('./public-base-url');

async function invoiceBelongsToFitMunch(stripe, invoice) {
  if (invoiceIsFitMunch(invoice)) return true;
  const subscription = invoice && invoice.subscription;
  if (subscription && typeof subscription === 'object' && subscriptionMatchesAllowlist(subscription)) {
    return true;
  }
  const subscriptionId = typeof subscription === 'string' ? subscription : '';
  if (!subscriptionId || typeof stripe?.subscriptions?.retrieve !== 'function') return false;
  let sub;
  try {
    sub = await stripe.subscriptions.retrieve(subscriptionId);
  } catch (err) {
    console.error('[webhook] invoice subscription retrieve failed', ...webhookErrorFields(err));
    const retry = retryableReadError(err);
    if (retry) throw retry;
    return false;
  }
  return subscriptionMatchesAllowlist(sub);
}

async function eventIsFitMunch(event, stripe) {
  const object = event?.data?.object || {};
  const type = event?.type || '';
  if (type === 'checkout.session.completed') return checkoutSessionIsFitMunch(object);
  if (
    type === 'customer.subscription.created' ||
    type === 'customer.subscription.updated' ||
    type === 'customer.subscription.deleted'
  ) {
    return subscriptionMatchesAllowlist(object);
  }
  if (typeof type === 'string' && type.startsWith('invoice.')) {
    return invoiceBelongsToFitMunch(stripe, object);
  }
  return false;
}

function sessionCustomerId(session) {
  if (!session) return '';
  if (typeof session.customer === 'string') return session.customer;
  return session.customer?.id || '';
}

function customerIdOf(sub) {
  if (!sub) return '';
  if (typeof sub.customer === 'string') return sub.customer;
  return sub.customer?.id || '';
}

async function subscriptionForEvent(stripe, sub) {
  if (!sub) return null;
  if (!sub.id || typeof stripe?.subscriptions?.retrieve !== 'function') return sub;
  try {
    const live = await stripe.subscriptions.retrieve(sub.id);
    return live || null;
  } catch (err) {
    console.error('[webhook] subscription retrieve failed', ...webhookErrorFields(err));
    // Retry by default. Only an allow-listed permanent error is acked.
    const retry = retryableReadError(err);
    if (retry) throw retry;
    return null;
  }
}

function fallbackAccessSub(session, customerId) {
  const planId = session.metadata?.plan || '';
  const priceId = session.metadata?.priceId || (typeof planId === 'string' && Object.hasOwn(PRICE_IDS, planId) ? PRICE_IDS[planId] : '') || '';
  const periodEnd = Math.floor(Date.now() / 1000) + TRIAL_PERIOD_DAYS * 24 * 60 * 60;
  const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id || '';
  return {
    id: subId,
    customer: customerId,
    status: 'trialing',
    metadata: session.metadata || {},
    current_period_end: periodEnd,
    items: { data: [{ price: { id: priceId } }] },
  };
}

async function applySubscriptionUpdate(stripe, sub, tierSource) {
  const storage = require('../server/storage.js');
  const user = await userForSubscriptionEvent(stripe, sub.customer ? { ...tierSource, customer: sub.customer } : tierSource);
  const { isCoachSubscription, coachTierUpdateFromStripe } = require('./fitmunch-coach-billing');
  if (isCoachSubscription(tierSource)) {
    const coachUpdate = coachTierUpdateFromStripe(tierSource);
    if (user) await storage.updateUserCoachBilling(user.id, coachUpdate, user.settings);
    console.log('Coach subscription updated');
    return;
  }
  const { tier, expiresAt } = subscriptionTierUpdateFromStripe(tierSource);
  if (user) {
    await storage.updateUserSubscription(user.id, tier, expiresAt);
    if (tier === 'free' && storage.effectiveTier({ ...user, subscriptionTier: 'free' }) === 'premium') {
      console.log('[comp] premium comp remains after Stripe set the tier to free');
    }
    const trialEnd = tierSource && tierSource.status === 'trialing' && tierSource.trial_end
      ? new Date(Number(tierSource.trial_end) * 1000).toISOString()
      : null;
    if (typeof storage.rememberConsumerBilling === 'function') {
      await storage.rememberConsumerBilling(user.id, {
        status: tierSource && tierSource.status ? tierSource.status : 'free',
        trialEnd,
      });
    }
  }
  console.log('FitMunch subscription updated');
}

async function grantCheckoutAccess(stripe, session) {
  const customerId = sessionCustomerId(session);
  if (!customerId) return null;
  const user = await userForSubscriptionEvent(stripe, { customer: customerId });
  if (!user) return null;
  const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id || '';
  if (subId && typeof stripe?.subscriptions?.retrieve === 'function') {
    try {
      const live = await stripe.subscriptions.retrieve(subId);
      if (live) {
        await applySubscriptionUpdate(stripe, live, live);
        return user;
      }
    } catch (err) {
      console.error('[webhook] subscription retrieve failed', ...webhookErrorFields(err));
      const retry = retryableReadError(err);
      if (retry) throw retry;
      return user;
    }
  }
  const fallback = fallbackAccessSub(session, customerId);
  await applySubscriptionUpdate(stripe, fallback, fallback);
  return user;
}

async function runDuplicateCleanup(stripe, customerId, hintEmail, eventId, extraSubs) {
  if (!customerId) return;
  try {
    await cancelNewerDuplicateSubscriptions(stripe, customerId, extraSubs || [], eventId);
    await cancelNewerDuplicatesAcrossCustomers(stripe, customerId, hintEmail, eventId);
  } catch (err) {
    if (isTransientWebhookError(err)) throw err;
    console.error('[checkout] duplicate cleanup failed');
  }
}

function claimUrlForSession(session, customerId) {
  if (!session || !session.id || !customerId) return '';
  if (sessionLoggedInUserId(session)) return '';
  const token = mintGuestClaimToken({ sessionId: session.id, customerId });
  if (!token) return '';
  return claimUrlForToken(token);
}

async function guestClaimUrl(stripe, session) {
  const customerId = sessionCustomerId(session);
  if (!customerId || sessionLoggedInUserId(session)) return '';
  try {
    const holder = await userForSubscriptionEvent(stripe, { customer: customerId });
    if (holder) return '';
  } catch (err) {
    if (isTransientWebhookError(err)) throw err;
    return '';
  }
  return claimUrlForSession(session, customerId);
}

async function sendCheckoutWelcome(stripe, session, event, customerEmail, customerName, planLabel, opts = {}) {
  if (!customerEmail) return;
  const sendKey = session && session.id ? `session:${session.id}` : (event && event.id ? `event:${event.id}` : '');
  let already = false;
  try {
    already = await stripeEvents.welcomeAlreadySent(sendKey);
  } catch (err) {
    if (isTransientWebhookError(err)) throw err;
    already = false;
  }
  if (already) return;
  const emailApi = require('../server/email.js');
  const claimUrl = await guestClaimUrl(stripe, session);
  let result;
  try {
    // trial '0': this email had used its trial, so Checkout charged today.
    // trialEnded: a repeat card ended the trial in this webhook (QA r2 M1).
    const trial = !(session?.metadata?.trial === '0') && !opts.trialEnded;
    result = await emailApi.sendWelcomeEmail(customerEmail, customerName, planLabel, claimUrl || undefined, {
      trial,
      trialEnded: Boolean(opts.trialEnded),
    });
  } catch (err) {
    if (isTransientWebhookError(err)) throw err;
    console.error('[welcome] send failed');
    return;
  }
  if (!result || result.success !== true) {
    console.error('Welcome email failed');
    return;
  }
  try {
    await stripeEvents.markWelcomeSent(sendKey);
  } catch (_) {
    console.error('[welcome] sent marker failed');
  }
  console.log('Welcome email sent');
}

function paymentMethodFingerprint(pm) {
  if (!pm || typeof pm !== 'object') return '';
  return (pm.card && pm.card.fingerprint) || '';
}

// Read-only. A trialing subscription whose card already backed a trial on
// another customer is reported so the welcome and trial_started stay honest.
// The subscription is not updated and nothing is billed from here.
async function reusedCardOnExistingSub(stripe, session) {
  const subId = typeof session?.subscription === 'string' ? session.subscription : session?.subscription?.id;
  if (!subId || typeof stripe?.subscriptions?.retrieve !== 'function') return false;
  try {
    const sub = await stripe.subscriptions.retrieve(subId, { expand: ['default_payment_method'] });
    if (!sub || sub.status !== 'trialing') return false;
    let pm = sub.default_payment_method;
    if (pm && typeof pm === 'string' && typeof stripe?.paymentMethods?.retrieve === 'function') {
      pm = await stripe.paymentMethods.retrieve(pm);
    }
    const fingerprint = paymentMethodFingerprint(pm);
    const customerId = sessionCustomerId(session);
    if (!fingerprint || !customerId) return false;
    const { cardBackedTrialForOtherCustomer } = require('./trial-guard');
    return cardBackedTrialForOtherCustomer(stripe, fingerprint, customerId);
  } catch (_) {
    return false;
  }
}

async function cardFromSetupSession(stripe, session) {
  const siId = typeof session?.setup_intent === 'string' ? session.setup_intent : session?.setup_intent?.id;
  if (!siId || typeof stripe?.setupIntents?.retrieve !== 'function') return { fingerprint: '', paymentMethodId: '' };
  const si = await stripe.setupIntents.retrieve(siId, { expand: ['payment_method'] });
  let pm = si && si.payment_method;
  if (pm && typeof pm === 'string' && typeof stripe?.paymentMethods?.retrieve === 'function') {
    const loaded = await stripe.paymentMethods.retrieve(pm);
    return { fingerprint: paymentMethodFingerprint(loaded), paymentMethodId: pm };
  }
  return {
    fingerprint: paymentMethodFingerprint(pm),
    paymentMethodId: (pm && pm.id) || '',
  };
}

async function openDisclosedNoTrialCheckout(stripe, session, customerId, priceId, planId) {
  if (typeof stripe?.checkout?.sessions?.list === 'function') {
    const open = await stripe.checkout.sessions.list({ customer: customerId, status: 'open', limit: 20 });
    const existing = (open?.data || []).find((cs) => {
      const meta = cs?.metadata || {};
      return meta.trial === '0' && (meta.priceId === priceId || meta.plan === planId);
    });
    if (existing) return { url: existing.url || '', id: existing.id || '' };
  }
  const meta = session.metadata || {};
  const params = buildSubscriptionCheckoutParams({
    customerId,
    priceId,
    origin: publicBaseUrl(),
    plan: planId,
    email: meta.email || '',
    successPath: meta.success_path || '/success.html?session_id={CHECKOUT_SESSION_ID}',
    cancelPath: meta.cancel_path || '/pricing?cancelled=1',
    userId: meta.userId || '',
    trial: false,
    sourcePage: meta.source_page,
    utm: { source: meta.utm_source, medium: meta.utm_medium, campaign: meta.utm_campaign },
  });
  const opened = await createFitMunchCheckoutSession(stripe, params, {
    idempotencyKey: stripeIdempotencyKey(['setup-paid', customerId, priceId, session.id || '']),
  });
  return { url: (opened && opened.url) || '', id: (opened && opened.id) || '' };
}

// The card is already on the customer. Decide the trial here, before any
// subscription exists. A reused card gets a Checkout the customer must
// finish, with the price on that Checkout, and is not billed by the server.
async function settleCollectedCard(stripe, session, event, customerEmail, customerName, planLabel) {
  const customerId = sessionCustomerId(session);
  if (!customerId) return;
  if (await customerStillHasLiveFitMunchSub(stripe, customerId)) return;
  const planId = session.metadata?.plan || '';
  const priceId = session.metadata?.priceId || '';
  if (!priceId) return;
  const card = await cardFromSetupSession(stripe, session);
  const { cardBackedTrialForOtherCustomer } = require('./trial-guard');
  const reused = card.fingerprint
    ? await cardBackedTrialForOtherCustomer(stripe, card.fingerprint, customerId)
    : false;
  if (reused) {
    const opened = await openDisclosedNoTrialCheckout(stripe, session, customerId, priceId, planId);
    if (!opened || !opened.url) {
      console.error('[trial-guard] no-trial checkout url missing');
    }
    if (card.fingerprint && typeof stripe?.customers?.update === 'function') {
      await stripe.customers.update(customerId, {
        metadata: { fm_trial_card: card.fingerprint, fm_trial_used: '1' },
      });
    }
    return;
  }
  const meta = session.metadata || {};
  await stripe.subscriptions.create({
    customer: customerId,
    items: [{ price: priceId }],
    trial_period_days: TRIAL_PERIOD_DAYS,
    ...(card.paymentMethodId ? { default_payment_method: card.paymentMethodId } : {}),
    metadata: {
      plan: planId,
      product: 'fitmunch',
      brand: 'FitMunch',
      app: 'fitmunch',
      ...(meta.source_page ? { source_page: meta.source_page } : {}),
      ...(meta.utm_source ? { utm_source: meta.utm_source } : {}),
      ...(meta.utm_medium ? { utm_medium: meta.utm_medium } : {}),
      ...(meta.utm_campaign ? { utm_campaign: meta.utm_campaign } : {}),
    },
  }, {
    idempotencyKey: stripeIdempotencyKey(['setup-trial', customerId, priceId, session.id || '']),
  });
  if (card.fingerprint && typeof stripe?.customers?.update === 'function') {
    await stripe.customers.update(customerId, {
      metadata: { fm_trial_card: card.fingerprint, fm_trial_used: '1' },
    });
  }
  await sendCheckoutWelcome(stripe, session, event, customerEmail, customerName, planLabel, {});
  try {
    const { scheduleFunnelEvent, trialStartedFromCheckoutSession } = require('./funnel-events');
    scheduleFunnelEvent(
      trialStartedFromCheckoutSession(session, 'webhook'),
      event && event.id ? `trial:${event.id}` : ''
    );
    const { recordTrialStartedForCheckout } = require('./activation-events');
    recordTrialStartedForCheckout(session, null, event && event.id);
  } catch (_) {
    /* funnel log must not change the webhook response */
  }
}

// Elite QA PR 78 M1: the same card cannot start a second FitMunch trial on
// a new customer. Never fails the webhook; logs a fixed label only.
// The cut no longer happens here. The card is judged before the subscription
// exists. This remains for callers that only need the stamp and the answer.
async function endReusedCardTrial(stripe, session, planId) {
  if (isCoachPlanName(planId)) return false;
  const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
  if (!subId || !stripe?.subscriptions?.retrieve) return false;
  try {
    const sub = await stripe.subscriptions.retrieve(subId, { expand: ['default_payment_method'] });
    const { endTrialIfCardReused } = require('./trial-guard');
    const ended = await endTrialIfCardReused(stripe, sub);
    if (ended) console.log('[trial-guard] repeat card: no trial on the next checkout');
    return ended;
  } catch (_) {
    console.error('[trial-guard] card check failed');
    return false;
  }
}

function invoiceCustomerId(invoice) {
  if (!invoice) return '';
  if (typeof invoice.customer === 'string') return invoice.customer;
  return (invoice.customer && invoice.customer.id) || '';
}

function cleanEmail(value) {
  const email = typeof value === 'string' ? value.trim() : '';
  if (!email || !email.includes('@')) return '';
  return email;
}

function invoiceCustomerEmail(invoice) {
  if (!invoice) return '';
  const direct = cleanEmail(invoice.customer_email);
  if (direct) return direct;
  if (invoice.customer && typeof invoice.customer === 'object') return cleanEmail(invoice.customer.email);
  return '';
}

// Stripe sets next_payment_attempt (unix seconds) when the retry schedule
// will try this invoice again, and leaves it null after the final attempt.
function stripeWillRetryInvoice(invoice) {
  const next = invoice && invoice.next_payment_attempt;
  return typeof next === 'number' && Number.isFinite(next) && next > 0;
}

// Paid access in this app is only active or trialing. past_due is stored
// as free, so a Stripe retry does not keep access unless the live
// subscription is still one of those two statuses.
function subscriptionStillGrantsAccess(subscription) {
  const status = subscription && subscription.status;
  return status === 'active' || status === 'trialing';
}

function paymentFailedCustomerFlags(invoice, subscription) {
  const willRetry = stripeWillRetryInvoice(invoice);
  return {
    willRetry,
    accessContinues: willRetry && subscriptionStillGrantsAccess(subscription),
  };
}

function paymentFailedSendKey(event, invoice, who) {
  const invoiceId = invoice && invoice.id ? String(invoice.id) : '';
  const hasAttempt = Boolean(invoice) && invoice.attempt_count != null && invoice.attempt_count !== '';
  const eventId = event && event.id ? String(event.id) : '';
  let basis = '';
  if (invoiceId && hasAttempt) basis = `${invoiceId}:${invoice.attempt_count}`;
  else if (eventId) basis = `event:${eventId}`;
  else if (invoiceId) basis = invoiceId;
  if (!basis || !who) return '';
  return `payment_failed:${basis}:${who}`;
}

function ownerAlertRecipients() {
  return String(process.env.ALERT_EMAIL_TO || '').split(',').map((part) => part.trim()).filter(Boolean);
}

function failureFromEmailResult(result) {
  const message = String((result && result.error) || '');
  const err = new Error('payment failed email was not sent');
  const match = /Resend error:\s*(\d+)/.exec(message);
  if (match) {
    const status = Number(match[1]);
    err.statusCode = status;
    // Same Idempotency-Key, request still in flight at Resend. Retry later.
    // Do not treat this as a second email, and do not tell the operator the
    // customer was skipped.
    if (status === 409 && /concurrent_idempotent_requests/.test(message)) {
      err.code = 'WEBHOOK_RETRY';
      err.idempotency = 'concurrent';
    } else if (status === 409 && /invalid_idempotent_request/.test(message)) {
      // Same key already accepted a different payload. That email went out.
      err.idempotency = 'already';
    } else if (status === 429 || status >= 500 || status === 401 || status === 403) {
      err.code = 'WEBHOOK_RETRY';
    }
  } else if (/ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|EPIPE|ENOTFOUND|fetch failed|socket hang up/i.test(message)) {
    err.code = 'WEBHOOK_RETRY';
  }
  return err;
}

async function releaseNotificationClaim(sendKey, claimToken) {
  try {
    await stripeEvents.releaseNotificationSend(sendKey, claimToken);
  } catch (err) {
    console.error('[payment-failed] send claim release failed');
    rethrowIfTransient(err);
  }
}

async function runEmailSend(send) {
  try {
    const result = await send();
    if (result && result.success === true) return { ok: true };
    return { ok: false, err: failureFromEmailResult(result) };
  } catch (err) {
    return { ok: false, err };
  }
}

async function deliverPaymentNotice(sendKey, send) {
  let claimToken = '';
  if (sendKey) {
    const claim = await stripeEvents.claimNotificationSend(sendKey);
    if (!claim.claimed) {
      // already is only a row marked sent. A fresh pending claim is still
      // in flight, or a release that never landed. Answer 500 so Stripe
      // comes back. A stale pending row was taken over above, with a new token.
      if (claim.sent) return 'already';
      const err = new Error('payment notice is still in progress');
      err.code = 'WEBHOOK_RETRY';
      throw err;
    }
    claimToken = claim.token;
  }
  const outcome = await runEmailSend(send);
  // ok: provider accepted this call, or replayed an earlier one with the same
  // idempotency key. already: this key was used for a different body, so the
  // earlier email is the one that went out. Either way the customer or
  // operator was emailed, and only this claim token may record that.
  const accepted = outcome.ok || (outcome.err && outcome.err.idempotency === 'already');
  if (accepted) {
    if (sendKey) await stripeEvents.markNotificationSent(sendKey, claimToken);
    return 'sent';
  }
  if (sendKey) await releaseNotificationClaim(sendKey, claimToken);
  rethrowIfTransient(outcome.err);
  console.error('[payment-failed] send failed');
  return 'failed';
}

async function subscriptionForPaymentFailure(stripe, invoice) {
  const embedded = invoice && invoice.subscription && typeof invoice.subscription === 'object'
    ? invoice.subscription
    : null;
  const subscriptionId = typeof invoice?.subscription === 'string'
    ? invoice.subscription
    : (embedded && embedded.id) || '';
  if (!subscriptionId || typeof stripe?.subscriptions?.retrieve !== 'function') return embedded;
  try {
    const live = await stripe.subscriptions.retrieve(subscriptionId);
    return live || embedded;
  } catch (err) {
    console.error('[webhook] subscription retrieve failed', ...webhookErrorFields(err));
    const retry = retryableReadError(err);
    if (retry) throw retry;
    return embedded;
  }
}

async function customerEmailForInvoice(stripe, invoice) {
  const direct = invoiceCustomerEmail(invoice);
  if (direct) return direct;
  const customerId = invoiceCustomerId(invoice);
  if (!customerId || typeof stripe?.customers?.retrieve !== 'function') return '';
  try {
    const customer = await stripe.customers.retrieve(customerId);
    return cleanEmail(customer && customer.email);
  } catch (err) {
    console.error('[webhook] customer retrieve failed', ...webhookErrorFields(err));
    const retry = retryableReadError(err);
    if (retry) throw retry;
    return '';
  }
}

async function notifyPaymentFailed(event, stripe) {
  const invoice = (event && event.data && event.data.object) || {};
  const subscription = await subscriptionForPaymentFailure(stripe, invoice);
  const flags = paymentFailedCustomerFlags(invoice, subscription);
  const customerEmail = await customerEmailForInvoice(stripe, invoice);
  const emailApi = require('../server/email.js');
  let customerNotified = false;

  const customerKey = paymentFailedSendKey(event, invoice, 'customer');
  if (!customerEmail) {
    console.warn('[payment-failed] customer email skipped: no address on the invoice');
  } else {
    const outcome = await deliverPaymentNotice(
      customerKey,
      () => emailApi.sendPaymentFailedEmail(customerEmail, {
        ...flags,
        idempotencyKey: customerKey,
      })
    );
    // already means a previous attempt marked the row sent. sent includes a
    // Resend replay of this same key. A pending claim throws above and does
    // not count as an email the customer received, so the owner alert is not
    // sent with customerNotified false after a successful send.
    customerNotified = outcome === 'sent' || outcome === 'already';
  }

  const recipients = ownerAlertRecipients();
  if (!recipients.length) {
    console.warn('[payment-failed] owner alert skipped: ALERT_EMAIL_TO is unset');
  } else {
    for (const to of recipients) {
      const ownerKey = paymentFailedSendKey(event, invoice, `owner:${to}`);
      await deliverPaymentNotice(
        ownerKey,
        () => emailApi.sendPaymentFailedOwnerAlert(to, {
          invoiceId: invoice.id || '',
          customerId: invoiceCustomerId(invoice),
          attempt: invoice.attempt_count,
          willRetry: flags.willRetry,
          customerNotified,
          idempotencyKey: ownerKey,
        })
      );
    }
  }
}

function cleanContactName(value) {
  return typeof value === 'string' ? value : '';
}

async function customerContact(stripe, sub) {
  const embedded = sub && sub.customer && typeof sub.customer === 'object' ? sub.customer : null;
  let email = cleanEmail(embedded && embedded.email);
  let name = cleanContactName(embedded && embedded.name);
  if (email) return { email, name };
  const customerId = customerIdOf(sub);
  if (!customerId || typeof stripe?.customers?.retrieve !== 'function') return { email: '', name };
  try {
    const customer = await stripe.customers.retrieve(customerId);
    return {
      email: cleanEmail(customer && customer.email),
      name: name || cleanContactName(customer && customer.name),
    };
  } catch (err) {
    console.error('[webhook] customer retrieve failed', ...webhookErrorFields(err));
    const retry = retryableReadError(err);
    if (retry) throw retry;
    return { email: '', name };
  }
}

async function releaseActivationClaims(subKey, subToken, eventKey, eventToken) {
  if (subKey && subToken) await stripeEvents.releaseNotificationSend(subKey, subToken);
  if (eventKey && eventToken) await stripeEvents.releaseNotificationSend(eventKey, eventToken);
}

function activationSendShouldRetry(result) {
  const message = String((result && result.error) || '');
  if (/Resend error:\s*(429|5\d\d|401|403)\b/.test(message)) return true;
  if (/ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|EPIPE|ENOTFOUND|fetch failed|socket hang up/i.test(message)) return true;
  return false;
}

// trialing -> active, once per subscription. The event id is stored too, so a
// retry of the same event is not a second email. invoice.payment_succeeded
// does not come through here.
async function maybeSendPremiumActivated(event, stripe, sub) {
  const previous = event && event.data && event.data.previous_attributes;
  if (!previous || previous.status !== 'trialing') return;
  if (!sub || sub.status !== 'active' || !sub.id) return;
  const { isCoachSubscription } = require('./fitmunch-coach-billing');
  if (isCoachSubscription(sub)) return;

  const contact = await customerContact(stripe, sub);
  if (!contact.email) {
    console.warn('[premium-active] email skipped: no address');
    return;
  }

  const subKey = `premium_active:${sub.id}`;
  const eventKey = event && event.id ? `premium_active_event:${event.id}` : '';
  const subClaim = await stripeEvents.claimNotificationSend(subKey);
  if (!subClaim.claimed) {
    if (subClaim.sent && eventKey) {
      const seen = await stripeEvents.claimNotificationSend(eventKey);
      if (seen.claimed) await stripeEvents.markNotificationSent(eventKey, seen.token);
    }
    if (subClaim.sent) return;
    const err = new Error('premium activation email is still in progress');
    err.code = 'WEBHOOK_RETRY';
    throw err;
  }

  let eventToken = '';
  if (eventKey) {
    const eventClaim = await stripeEvents.claimNotificationSend(eventKey);
    if (!eventClaim.claimed) {
      if (eventClaim.sent) {
        await stripeEvents.markNotificationSent(subKey, subClaim.token);
        return;
      }
      await stripeEvents.releaseNotificationSend(subKey, subClaim.token);
      const err = new Error('premium activation email is still in progress');
      err.code = 'WEBHOOK_RETRY';
      throw err;
    }
    eventToken = eventClaim.token;
  }

  const emailApi = require('../server/email.js');
  let result;
  try {
    result = await emailApi.sendPremiumActivatedEmail(contact.email, {
      name: contact.name,
      idempotencyKey: subKey,
    });
  } catch (err) {
    await releaseActivationClaims(subKey, subClaim.token, eventKey, eventToken);
    if (isTransientWebhookError(err)) throw err;
    console.error('[premium-active] send failed');
    return;
  }
  if (!result || result.success !== true) {
    await releaseActivationClaims(subKey, subClaim.token, eventKey, eventToken);
    if (activationSendShouldRetry(result)) {
      const err = new Error('premium activation email was not sent');
      err.code = 'WEBHOOK_RETRY';
      throw err;
    }
    console.error('[premium-active] send failed');
    return;
  }
  await stripeEvents.markNotificationSent(subKey, subClaim.token);
  if (eventKey && eventToken) await stripeEvents.markNotificationSent(eventKey, eventToken);
  console.log('Premium activation email sent');
}

async function dispatchStripeEvent(event, stripe) {
  const storage = require('../server/storage.js');
  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object;
      const customerEmail = session.customer_details?.email || session.metadata?.email;
      const customerName = session.customer_details?.name || '';
      const planId = session.metadata?.plan || '';
      const planLabels = { 'pt-starter': 'Starter', 'pt-pro': 'Pro', 'premium': 'Premium', 'premium-annual': 'Premium (yearly)' };
      const planLabel = planLabels[planId] || planId || 'PT';
      const customerId = sessionCustomerId(session);
      if ((session.mode === 'setup' || session.metadata?.fm_card_setup === '1') && !isCoachPlanName(planId)) {
        try {
          await settleCollectedCard(stripe, session, event, customerEmail, customerName, planLabel);
        } catch (err) {
          console.error('[trial-guard] card setup failed', ...webhookErrorFields(err));
          if (isTransientWebhookError(err)) throw err;
        }
        return;
      }
      const accessUser = await grantCheckoutAccess(stripe, session);
      if (customerId) await runDuplicateCleanup(stripe, customerId, customerEmail, event.id, []);
      // A reused card is refused a trial before the subscription exists.
      // This read does not end a trial and does not bill.
      const ended = isCoachPlanName(planId) ? false : await reusedCardOnExistingSub(stripe, session);
      console.log('Checkout completed');
      await sendCheckoutWelcome(stripe, session, event, customerEmail, customerName, planLabel, { trialEnded: ended });
      try {
        // No trial_started when no trial applies (repeat card or trial used).
        if (!isCoachPlanName(planId) && !ended && session.metadata?.trial !== '0') {
          const { scheduleFunnelEvent, trialStartedFromCheckoutSession } = require('./funnel-events');
          scheduleFunnelEvent(
            trialStartedFromCheckoutSession(session, 'webhook'),
            event && event.id ? `trial:${event.id}` : ''
          );
          const { recordTrialStartedForCheckout } = require('./activation-events');
          recordTrialStartedForCheckout(session, accessUser, event && event.id);
        }
      } catch (_) {
        /* funnel log must not change the webhook response */
      }
      return;
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      const snapshot = event.data.object;
      const live = await subscriptionForEvent(stripe, snapshot);
      if (live) await applySubscriptionUpdate(stripe, live, live);
      const customerId = customerIdOf(snapshot);
      const statusNow = live ? live.status : snapshot.status;
      const runDedupe = Boolean(customerId) && (
        event.type === 'customer.subscription.created' ||
        (event.type === 'customer.subscription.updated' && LIVE_SUBSCRIPTION_STATUSES.includes(statusNow))
      );
      if (runDedupe) {
        await runDuplicateCleanup(stripe, customerId, undefined, event.id, [live || snapshot]);
      }
      if (event.type === 'customer.subscription.updated') {
        await maybeSendPremiumActivated(event, stripe, live || snapshot);
      }
      return;
    }
    case 'customer.subscription.deleted': {
      const snapshot = event.data.object;
      let sub = snapshot;
      if (snapshot && snapshot.id && typeof stripe?.subscriptions?.retrieve === 'function') {
        try {
          const live = await stripe.subscriptions.retrieve(snapshot.id);
          if (live && LIVE_SUBSCRIPTION_STATUSES.includes(live.status)) {
            console.log('FitMunch subscription cancel ignored; subscription is still live');
            return;
          }
          if (live) sub = live;
        } catch (err) {
          console.error('[webhook] subscription retrieve failed', ...webhookErrorFields(err));
          const retry = retryableReadError(err);
          if (retry) throw retry;
          // Permanent. A deleted subscription is a real cancel; any other
          // rejected read changes nothing.
          if (isStripeResourceMissing(err)) {
            sub = { ...snapshot, status: 'canceled' };
          } else {
            return;
          }
        }
      }
      const user = await userForSubscriptionEvent(stripe, sub);
      const {
        isCoachSubscription,
        coachTierUpdateFromStripe,
        customerStillHasLiveCoachSub,
      } = require('./fitmunch-coach-billing');
      if (isCoachSubscription(sub)) {
        const stillCoach = sub.customer
          ? await customerStillHasLiveCoachSub(stripe, sub.customer, sub.id)
          : false;
        if (user && !stillCoach) {
          const coachUpdate = coachTierUpdateFromStripe({ ...sub, status: 'canceled' });
          await storage.updateUserCoachBilling(user.id, coachUpdate, user.settings);
        }
        if (stillCoach) console.warn('[coach] ignored cancel; a live Coach subscription remains');
        else console.log('Coach subscription cancelled');
        return;
      }
      const stillLive = sub.customer
        ? await customerStillHasLiveFitMunchSub(stripe, sub.customer, sub.id)
        : false;
      if (user && !stillLive) {
        await storage.updateUserSubscription(user.id, 'free', null);
        if (storage.effectiveTier({ ...user, subscriptionTier: 'free' }) === 'premium') {
          console.log('[comp] premium comp remains after Stripe set the tier to free');
        }
      }
      if (stillLive) console.warn('[checkout] ignored cancel; a live FitMunch subscription remains');
      else console.log('FitMunch subscription cancelled');
      return;
    }
    case 'invoice.payment_failed':
      console.warn('Payment failed');
      await notifyPaymentFailed(event, stripe);
      return;
    default:
      return;
  }
}

function rethrowIfTransient(err) {
  if (isTransientWebhookError(err)) throw err;
}

module.exports = {
  eventIsFitMunch,
  endReusedCardTrial,
  dispatchStripeEvent,
  invoiceBelongsToFitMunch,
  paymentFailedCustomerFlags,
  paymentFailedSendKey,
  maybeSendPremiumActivated,
  rethrowIfTransient,
};
