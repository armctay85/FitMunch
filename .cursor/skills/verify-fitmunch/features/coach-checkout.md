# Coach checkout

Coach checkout lets a trainer start a 14-day trial. `A$39` a month covers up to 10 clients. `A$79` a month is unlimited. The Stripe session is a subscription, not a setup-mode card collection.

## Sub-features

- `coach-plans` shows both prices on `/for-pts.html#coach`.
- `coach-39-form` opens the trainer register for `plan=coach-39`.
- `coach-79-form` opens the trainer register for `plan=coach-79`.
- `coach-39-session` and `coach-79-session` open test subscription Checkout for `3900` and `7900` cents.

## How to get to it (user POV)

- Open `/for-pts.html#coach`, or choose `See Coach plans` on `/pricing`.
- Choose `Start the 14-day Coach trial` on the `A$39` plan or the `A$79` plan.
- Enter name, email, and password, and choose `Start Coach trial`.

## Driving it with verify-fitmunch

Preconditions:

- Doctor reports Coach `A$39` and `A$79`.
- Use a new email per plan, `qa-coach-39-<run-id>@verify.fitmunch.invalid` and `qa-coach-79-<run-id>@verify.fitmunch.invalid`.

- **Plans.** Run `node .cursor/skills/verify-fitmunch/scripts/verify.mjs drive coach-checkout`. `/for-pts.html#coach` shows `A$39` and `A$79`.
- **Form.** The `A$39` link is `a[href="/login.html?plan=coach-39#register"]`. The `A$79` link is `a[href="/login.html?plan=coach-79#register"]`. `#register-btn` reads `Start Coach trial`. Name and password stay on the form.
- **Stripe absent.** Do not submit the form. The report says `checkout UNPROVEN`. Evidence contains `coach-plans.png`, `coach-coach-39-form.png`, and `coach-coach-79-form.png`.
- **Stripe test.** Submit the form. This writes a test-mode Checkout session and a test customer. `/api/coach/checkout` returns a session id starting with `cs_test_`. `mode` is `subscription`, `livemode` is false, currency is `aud`, and the amount is `3900` or `7900` with interval `month`. `custom_text.submit.message` is empty. The hosted page is screenshotted. The run then expires the session and deletes the test customer. The Premium setup sentence must not be required on this page.
- **Proof.** Evidence contains `checkout-coach-39.txt` and `checkout-coach-79.txt` when the key is present. The run expires each session and deletes the test customer.

## Gotchas

- Coach is not the email-only Premium review. Submitting creates a trainer account and then Checkout. With no Stripe key, stop on the form.
- A consumer token on this form is the wrong account. Use a fresh browser context.
- An active FitMunch subscription on that customer returns an already-subscribed state instead of a new session. Use a new email.
- Do not describe Coach as setup mode. Premium trials are setup mode. Coach trials are subscription mode.
