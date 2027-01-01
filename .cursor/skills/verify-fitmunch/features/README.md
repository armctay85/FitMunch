# FitMunch verification map

This directory is the source for the customer-facing browser app. Read it before driving. Then use the matching feature file.

## Baseline preconditions

- Launch with `node .cursor/skills/verify-fitmunch/scripts/verify.mjs launch` from the repo root.
- The base URL is the `base=` value from that command, on `127.0.0.1` and a free port.
- Postgres data lives under the system temp dir for that run id. Do not set `DATABASE_URL` yourself for this run.
- `node .cursor/skills/verify-fitmunch/scripts/verify.mjs doctor` must report that URL, that pid, and `service=fitmunch`.
- Never drive a server this verification run did not start.
- `STRIPE_SECRET_KEY` is read from the environment. A test-mode key runs Checkout, then expires each session and deletes each test customer. An absent key leaves checkout `UNPROVEN` and the run exits non-zero unless `--allow-unproven` is set. That flag still prints `UNPROVEN`. Any other key aborts the run.

## Driving conventions

- Start each feature from the baseline unless its preconditions say otherwise.
- Use the ids and accessible names in the feature file.
- Treat each command as literal.
- Run browser steps through `node .cursor/skills/verify-fitmunch/scripts/verify.mjs drive <feature>`.
- Leave files in `.cursor/skills/verify-fitmunch/evidence/<run-id>/`. Cleanup does not delete them.

## Proof and skip reporting

- Record the action and the state it produced.
- UI proof is a screenshot and an ARIA snapshot in the evidence directory.
- Account proof includes `GET /api/auth/me` returning the QA email after sign-up and again after sign-in.
- Checkout proof includes the review screen, then the hosted page and the Checkout Session. `livemode` must be false. Do not print the secret key or the full Checkout URL.
- When the secret key is absent, report `checkout UNPROVEN`. Do not report that as a completed payment. The default exit is non-zero.
- When a path cannot be reached, report the command and the missing precondition. Do not substitute a different entry point and call it the same proof.

## Feature entry contract

Each feature file has an H1, one opening paragraph, and these H2 sections in order.

1. `Sub-features`
2. `How to get to it (user POV)`
3. `Driving it with verify-fitmunch`
4. `Gotchas`

## Features

- [Home](./home.md) is the marketing page at `/`.
- [Account](./account.md) is free sign-up and sign-in.
- [Pricing](./pricing.md) is monthly `A$19.99` and yearly `A$149.99`.
- [Promise rows](./promise-rows.md) is the Free, Premium, and Coach comparison table.
- [Premium checkout](./premium-checkout.md) is the email review and the Stripe setup-mode trial.
- [Coach checkout](./coach-checkout.md) is the trainer trial at `A$39` and `A$79`.
