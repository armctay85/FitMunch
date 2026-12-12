---
name: verify-fitmunch
description: "Drive the FitMunch web app locally. Start an isolated server, sign up and sign in, walk pricing and Stripe test checkout, and screenshot the proof. Use for verify-fitmunch, local FitMunch proof, or after a customer-flow change."
---

# Verify FitMunch

Drive the browser app the way a customer does. The site is `fitmunch.com.au`. Locally it is the Express server in this repo (`server.js`, pages in `public/`). One run owns one Postgres cluster, one port, and one evidence directory. Do not point it at a shared or production database.

Read the feature map in [features/README.md](features/README.md) before driving. A proof that uses one entry point is incomplete when the map lists another.

## Launch

From the repo root:

```bash
npm install
node .cursor/skills/verify-fitmunch/scripts/verify.mjs launch
```

`npm install` is required on a fresh clone. The script then:

1. Refuses a `STRIPE_SECRET_KEY` that does not start with `sk_test_`. It makes no Stripe call.
2. Starts PostgreSQL 16 from a new data directory under the system temp dir. Install the binaries with `sudo apt-get install postgresql` when `initdb` is missing. The system service is not used.
3. Runs `lib/db-migrate.js` `ensureSchema` before the server is called ready.
4. Starts `node server.js` on a free port. `server.js` listens on `0.0.0.0`. Drive it at `http://127.0.0.1:<port>` only. The child gets `NODE_ENV=development`, `DATABASE_SSL=0`, and a local `JWT_SECRET`. Those values are set before `dotenv` loads, so a developer `.env` cannot replace the database URL or inject a Stripe key.
5. Waits until `GET /api/health` returns `status` `ok` and `service` `fitmunch`.

Ready means the schema migration has finished and health is ok. A health check on its own is not ready.

Stripe price ids for this run are the test catalog in `docs/stripe-test-mode.md`. The server process gets `STRIPE_PRICE_PREMIUM_ANNUAL` so the yearly control is visible. `STRIPE_SECRET_KEY` is passed through only when it is an `sk_test_` key, and only then are `STRIPE_TEST_PRICE_OVERRIDE=1` and `STRIPE_PRICE_PREMIUM_MONTHLY_OVERRIDE` set. An absent key is replaced with an empty value so checkout stays disabled.

Chrome or Chromium must be on `CHROME` or `/usr/bin/google-chrome`. `playwright-core` comes from `npm install`.

`launch` prints `launch ok run=<id> base=<url> stripe=test|absent` and then returns. The server keeps running until cleanup. Do not wait on the `launch` process.

## Doctor

```bash
node .cursor/skills/verify-fitmunch/scripts/verify.mjs doctor
```

Doctor reads `.cursor/skills/verify-fitmunch/evidence/latest`. It passes only when all of these are true:

- The pid is alive, its command line contains `server.js`, and its environment has this run's `PORT` and `DATABASE_URL`.
- `GET /api/health` is `ok` for `fitmunch`.
- `GET /api/pricing/config` reports Premium `A$19.99`, yearly available, Coach `A$39` and `A$79`.

Run doctor before the first drive, and again after anything surprising. Do not drive a server this run did not start.

## Drive

```bash
node .cursor/skills/verify-fitmunch/scripts/verify.mjs drive
node .cursor/skills/verify-fitmunch/scripts/verify.mjs drive account
```

Feature names: `home`, `account`, `pricing`, `promise-rows`, `premium-checkout`, `coach-checkout`.

`drive` with no name runs every feature, in that order. Doctor runs first. The browser is headless Chrome at 1440 by 900, and pricing yearly is also driven at 390. Prefer the selectors in the feature files (`#reg-email`, `#review-confirm`, `table.plan-compare`, `a[href="/login.html?plan=coach-39#register"]`).

The whole loop, including cleanup, is:

```bash
node .cursor/skills/verify-fitmunch/scripts/verify.mjs
```

`STRIPE_SECRET_KEY` comes from the environment. Never print it, log it, or write it into evidence. The script redacts `sk_test_`, `sk_live_`, `rk_test_`, and `rk_live_` values.

When the key is absent, Premium still opens the review step and Coach still opens the trainer form. Checkout is not created. The report says `checkout UNPROVEN` and the process exits non-zero. `--allow-unproven` still prints `UNPROVEN` and lets the exit stay zero. A silent pass is not allowed.

When the key starts with the test prefix, Premium monthly and yearly walk email, review, and confirm into Stripe Checkout. Coach walks the trainer form into `/api/coach/checkout`. The script then reads the hosted page and the Checkout Session. It does not type a card. Those calls are Stripe test-mode writes: each session is expired and each test customer is deleted afterwards.

A live key, or any other non-empty key, exits `2` with `stripe: refused` before Postgres starts and before any Stripe call.

## Evidence

Screenshots, ARIA snapshots, checkout notes, `server.log`, and `report.txt` go to:

`.cursor/skills/verify-fitmunch/evidence/<run-id>/`

That directory is gitignored. Cleanup must leave it in place.

A UI proof is a screenshot plus the ARIA snapshot. Name the feature in the report line. Checkout proof, when the key is present, records the session id, `mode`, `livemode=false`, amount in cents, currency, the session `custom_text.submit.message`, and whether the hosted page text contains that message. Premium setup sessions must show the trial sentence from `lib/fitmunch-checkout.js`. Coach trial sessions are subscription mode and have no `custom_text`. Do not call a Coach page verified by the Premium sentence.

Capture the action and the next state. For an account, that is the form submit and a later `GET /api/auth/me` that returns the same email. For pricing, that is the yearly control and the price text that follows. For checkout, that is the review screen and the hosted page.

Do not complete payment. Do not send mail. `RESEND_API_KEY` is blank for the child process.

## Cleanup

```bash
node .cursor/skills/verify-fitmunch/scripts/verify.mjs cleanup
```

Cleanup sends `SIGTERM` only to a pid that is still that run's `server.js` with that run's port and database URL. It then stops that run's Postgres and deletes the temp data directory. It does not kill by process name. With no run id, cleanup does this for every run recorded under the evidence directory. `run` also stops its own server on SIGINT or SIGTERM. Evidence stays. A non-test `STRIPE_SECRET_KEY` does not block cleanup.

`launch` also stops Postgres left behind by a dead earlier run. It does not stop a live run.

After cleanup, `report.txt` must still be in the evidence directory. A cleanup that removes that directory is a failure.

## Helpers

The only helper is the script above. From the repo root:

```bash
node .cursor/skills/verify-fitmunch/scripts/verify.mjs self-check
node .cursor/skills/verify-fitmunch/scripts/verify.mjs
node .cursor/skills/verify-fitmunch/scripts/verify.mjs --help
```

`self-check` checks the Stripe decision, redaction, session judge, and promise-row catalog. It does not start a server and it does not call Stripe.

Keep the map honest with `/maintain-verification-skill` when customer flows change.
