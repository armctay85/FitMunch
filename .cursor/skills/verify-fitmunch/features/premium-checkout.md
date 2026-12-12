# Premium checkout

Premium checkout lets a signed-out visitor review the trial, then open Stripe Checkout. A new trial collects the card in setup mode. Monthly is `A$19.99`. Yearly is `A$149.99`.

## Sub-features

- `premium-review-monthly` shows `A$19.99 a month` and `A$0` today.
- `premium-review-yearly` shows `A$149.99 a year` and `A$0` today.
- `premium-setup-monthly` opens a test Checkout Session in setup mode whose `custom_text` is the monthly trial sentence.
- `premium-setup-yearly` opens the same kind of session for the yearly sentence.

## How to get to it (user POV)

- Open `/pricing`.
- Leave `Monthly` selected, or choose `Yearly`.
- Choose `Start the 14-day trial`.
- Enter an email and choose `Start the 14-day trial` again.
- On `Confirm your trial`, choose `Confirm and continue to secure card payment`.

## Driving it with verify-fitmunch

Preconditions:

- Doctor reports yearly pricing available.
- The browser has no `fm_token`. A stored token skips the email-only review and uses the signed-in checkout instead.
- The email has not been used for a FitMunch trial. The script uses `qa-premium-<run-id>@verify.fitmunch.invalid` and `qa-premium-annual-<run-id>@verify.fitmunch.invalid`.

- **Review monthly.** Run `node .cursor/skills/verify-fitmunch/scripts/verify.mjs drive premium-checkout`. From `/pricing`, choose `Start the 14-day trial`, enter the email, and choose the register button. `#review-price` reads `A$19.99 a month`. `#review-today` reads `A$0`.
- **Review yearly.** Choose `Yearly` on `/pricing` first. `#review-price` reads `A$149.99 a year`. `#review-today` reads `A$0`.
- **Stripe absent.** Do not choose `Confirm and continue to secure card payment`. The report says `checkout UNPROVEN`. The default command exits non-zero. Evidence contains `review-premium.png` and `review-premium-annual.png`.
- **Stripe test.** Choose confirm. This writes a test-mode Checkout session and a test customer. The page goes to Checkout. The session id starts with `cs_test_`. `mode` is `setup`, `livemode` is false, currency is `aud`, and the Price is `1999` monthly or `14999` yearly. `custom_text.submit.message` is `14-day free trial, then A$19.99 a month. If this email or this card has already had a FitMunch trial, you'll be charged A$19.99 today.` or the yearly sentence with `A$149.99 a year` and `A$149.99 today`. The hosted page text contains that same sentence. The run then expires the session and deletes the test customer.
- **Proof.** Evidence contains `checkout-premium.png` and `checkout-premium-annual.png` plus a `.txt` note of the session fields. The run expires the session and deletes the test customer. It does not enter a card.

## Gotchas

- Confirm is the Checkout call. Skipping it is required when the key is absent. Clicking it against a server with no Stripe key shows an error and is not a skip.
- Setup mode has no line items. The amount comes from the test Price id, not from a line on the session.
- A session with `livemode` true fails the run. Do not continue.
- Do not print `STRIPE_SECRET_KEY` or the Checkout URL. The session id is enough.
