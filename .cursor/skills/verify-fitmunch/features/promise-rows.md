# Promise rows

Promise rows are the comparison table on `/pricing`. Each row is one promise about Free, Premium, Coach for 10 clients, or Coach unlimited.

## Sub-features

- `promise-price` shows `A$0 forever`, `A$19.99 a month`, `A$39 a month`, and `A$79 a month`.
- `promise-consumer` shows logging, lists, AI allowance, and the no-AI meal plan.
- `promise-coach` shows client plans, dietary flags, the draft shop, branding, share, adherence, and client caps.
- `promise-trial` shows no trial on Free, the Premium trial sentence, and the Coach trial sentence.

## How to get to it (user POV)

- Open `/pricing`.
- Read the table captioned `Compare Free, Premium and Coach`.
- Choose `Monthly` before comparing the Premium trial cell. Yearly changes that cell to the `A$149.99` sentence.

## Driving it with verify-fitmunch

Preconditions:

- Doctor reports a healthy base URL.
- `Monthly` is selected so the Premium trial cell is the `A$19.99` sentence.

- **Read the table.** Run `node .cursor/skills/verify-fitmunch/scripts/verify.mjs drive promise-rows`. The script selects `Monthly`, then reads every `table.plan-compare tbody tr`.
- **Price row.** Cells are `Price`, `A$0 forever`, `A$19.99 a month`, `A$39 a month`, `A$79 a month`.
- **Trial row.** The row name is `14-day free trial`. Free is `No`. Premium includes `you'll be charged A$19.99 today`. Both Coach cells are `Yes. Cancel before the trial ends and you are not charged.`
- **Other rows.** These names are present, in order, with the Free, Premium, and both Coach cells from the page: `Food, meal, workout and progress logging`, `Shopping lists and favourites`, `AI coach chat, meal plans, workout plans, receipt scans and the weekly review`, `Meal plan from your targets when AI is not used`, `7-day client meal plan from that client's targets`, `Dietary flags on the client plan`, `Draft supermarket list scaled to household size`, `Practice name, accent colour and logo on the share page and PDF`, `Share link or PDF`, `Adherence from that client's meal logs`, `Active clients`.
- **Proof.** The command fails if any cell differs. Evidence contains `promise-rows.png` and `promise-rows.aria.txt`.

## Gotchas

- Yearly billing rewrites only the Premium trial cell. Assert promise rows while `Monthly` is pressed, or the `A$19.99` trial sentence will not match.
- A skipped Stripe checkout does not skip this table. The rows are on the public page.
- Do not count a row as proved because another row rendered.
