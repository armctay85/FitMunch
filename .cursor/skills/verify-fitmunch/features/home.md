# Home

Home is the public marketing page. The hero states the product line a visitor sees before pricing or an account.

## Sub-features

- `home-hero` shows the heading `Your body wrote the trolley.`

## How to get to it (user POV)

- Open `/`.

## Driving it with verify-fitmunch

Preconditions:

- Doctor reports a healthy base URL.

- **Open home.** Go to `/`. Run `node .cursor/skills/verify-fitmunch/scripts/verify.mjs drive home`. The heading reads `Your body wrote the trolley.`
- **Proof.** The evidence directory contains `home.png` and `home.aria.txt`. Both show that heading.

## Gotchas

- `/` and the hero are public. They do not need a QA account or Stripe.
- A server that answers `/api/health` but was not started by this run is not a valid target.
