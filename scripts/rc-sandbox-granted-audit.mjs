#!/usr/bin/env node
/**
 * DRY-RUN REPORT ONLY. SELECT statements inside a READ ONLY transaction. No writes.
 *
 * Lists accounts whose Premium may have come from a RevenueCat SANDBOX event
 * before the sandbox guard shipped. Sandbox events were never recorded per
 * account, so this is a CANDIDATE list, not proof. Signals used:
 *   - users.subscription_tier is not 'free' (Premium is stored)
 *   - no stripe_customer_id
 *   - no settings.consumerBilling status
 *   - no settings.coach.subscriptionId
 * A real App Store subscriber also matches these signals, so check each
 * candidate in the RevenueCat dashboard (environment column) before acting.
 * Nothing here changes any account. Emails are not printed.
 *
 * Usage (owner runs it, against the database they choose):
 *   DATABASE_URL=... node scripts/rc-sandbox-granted-audit.mjs
 */
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required. This script only reads.');
  process.exit(2);
}

const client = new pg.Client({ connectionString: url, ssl: process.env.PGSSL_DISABLE === '1' ? false : { rejectUnauthorized: false } });

const SQL = `
SELECT id, created_at, subscription_tier, subscription_expires_at
FROM users
WHERE COALESCE(subscription_tier, 'free') <> 'free'
  AND COALESCE(stripe_customer_id, '') = ''
  AND COALESCE(settings->'consumerBilling'->>'status', '') = ''
  AND COALESCE(settings->'coach'->>'subscriptionId', '') = ''
ORDER BY created_at DESC
LIMIT 1000`;

try {
  await client.connect();
  await client.query('BEGIN READ ONLY');
  const { rows } = await client.query(SQL);
  await client.query('ROLLBACK');
  console.log('RevenueCat sandbox audit. DRY RUN. CANDIDATE LIST ONLY, exact attribution is not possible.');
  console.log('Signals: premium tier stored, no Stripe customer, no consumerBilling status, no Coach subscription id.');
  console.log('Real App Store subscribers match too. Confirm each id in the RevenueCat dashboard before any change.');
  console.log(`Candidates: ${rows.length}${rows.length === 1000 ? ' (limit reached)' : ''}`);
  for (const r of rows) {
    const made = r.created_at ? new Date(r.created_at).toISOString() : 'unknown';
    const exp = r.subscription_expires_at ? new Date(r.subscription_expires_at).toISOString() : 'none';
    console.log(`${r.id}\ttier=${r.subscription_tier}\tcreated=${made}\texpires=${exp}`);
  }
} catch (err) {
  console.error('Audit failed:', err && err.code ? err.code : 'error');
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
