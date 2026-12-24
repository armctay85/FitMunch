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
- **Yearly at 1440.** Choose `Yearly`. `#premium-price` includes `A$149.99`. The trial note and the trial cell include `Premium:` and `A$149.99`. Every `a[data-fm-plan="premium"]` link, hero and card, contains `billing=annual`. The Coach card shows `A$39` and `A$79`. The h1, hero paragraph, FAQ, and terms are read and each of the last three includes `Premium:`.
- **Back to monthly.** Choose `Monthly`. The price, trial note, trial cell, h1, hero paragraph, FAQ, and terms each include `A$19.99` again, and no premium link still has `billing=annual`.
- **Yearly at 390.** Repeat the yearly checks at a 390px viewport.
- **Proof.** Evidence contains `pricing-monthly.png`, `pricing-yearly.png`, `pricing-yearly-390.png`, and their `.aria.txt` files.

## Gotchas

- The comparison table's Price row keeps `A$19.99 a month` when Yearly is selected. The yearly amount is `#premium-price`, the trial note, and the trial cell. Promise rows cover the table.
- `Start the 14-day trial` is the hero link. `Start Premium trial` is the plan card. Both must carry `billing=annual` after Yearly is selected.
- Do not treat the static HTML fallback as proof if doctor says the pricing config is wrong.
