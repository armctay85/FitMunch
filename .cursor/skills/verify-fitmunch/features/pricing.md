# Pricing

Pricing shows Premium monthly and yearly prices and sends the visitor into the trial review.

## Sub-features

- `pricing-monthly` shows `A$19.99` a month.
- `pricing-yearly` shows `A$149.99` a year and points the trial link at `billing=annual`.
- `pricing-coach-teaser` shows Coach `A$39` and `A$79` and links to Coach plans.

## How to get to it (user POV)

- Open `/pricing`.
- Choose `Monthly` or `Yearly` in `Premium billing`.
- Choose `Start the 14-day trial` or `Start Premium trial`.
- Choose `See Coach plans`.

## Driving it with verify-fitmunch

Preconditions:

- Doctor reports yearly pricing available, Premium `A$19.99`, Coach `A$39` and `A$79`.
- The `Premium billing` group is visible. If it stays hidden, yearly is not configured and this feature fails.

- **Monthly.** Open `/pricing`. Run `node .cursor/skills/verify-fitmunch/scripts/verify.mjs drive pricing`. `#premium-price` includes `A$19.99`.
- **Yearly.** Choose `Yearly`. `#premium-price` includes `A$149.99`. `#premium-trial-note` includes `A$149.99 a year`. The Premium trial link contains `billing=annual`.
- **Back to monthly.** Choose `Monthly`. `#premium-price` includes `A$19.99` again.
- **Proof.** Evidence contains `pricing-monthly.png`, `pricing-yearly.png`, and their `.aria.txt` files.

## Gotchas

- The comparison table's Price row keeps `A$19.99 a month` when Yearly is selected. The yearly amount is `#premium-price`, the trial note, and the trial cell. Promise rows cover the table.
- `Start the 14-day trial` is the hero link. `Start Premium trial` is the plan card. Both must carry `billing=annual` after Yearly is selected.
- Do not treat the static HTML fallback as proof if doctor says the pricing config is wrong.
