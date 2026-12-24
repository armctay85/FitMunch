# Account

Account lets a new customer create a free FitMunch login, sign out, and sign in again. The app then shows that same person.

## Sub-features

- `account-register` creates a free account from the register form.
- `account-sign-out` returns to the sign-in form.
- `account-sign-in` opens the app again for that email.

## How to get to it (user POV)

- Open `/login.html#register` and choose `Create Free Account`.
- Choose `Sign out` in the app.
- Open `/login.html` and choose `Sign In`.

## Driving it with verify-fitmunch

Preconditions:

- Doctor reports a healthy base URL on this run's database.
- No account yet uses `qa-<run-id>@verify.fitmunch.invalid`.

- **Register.** Open `/login.html#register`. Fill `Your Name`, `Email`, and `Password` (`#reg-name`, `#reg-email`, `#reg-password`). Choose `Create Free Account` (`#register-btn`). The browser lands on `/app.html`, and `Sign out` is visible.
- **Read the account.** `GET /api/auth/me` with the stored token returns that email.
- **Sign out.** Choose `Sign out`. The browser lands on `/login.html`.
- **Sign in.** Fill `#login-email` and `#login-password`. Choose `Sign In` (`#login-btn`). The browser lands on `/app.html`, and `/api/auth/me` returns the same email.
- **Proof.** Run `node .cursor/skills/verify-fitmunch/scripts/verify.mjs drive account`. Evidence contains `account-signed-up.png` and `account-signed-in.png`.

## Gotchas

- This path has no `plan` query. A `plan=premium` link hides the name and password and does not create the password account. Use the Premium checkout feature for that link.
- Password length must be at least 8.
- The email is `@verify.fitmunch.invalid` so the run does not send mail to a real inbox. Welcome mail is not proof. `/api/auth/me` is the proof.
- `#register-error` or `#login-error` with class `show` is a failure. Do not continue to Checkout.
