# Pocket Assist — product spec

Open-source, self-hostable personal money tracker for one person or household per account.
Licence: AGPL-3.0.

## Why it exists

Pocket Assist is for people paid on a regular cycle who are saving toward something specific.
Two failure modes drive the design:

1. **"Leftover looks spendable."** After paying bills, whatever remains in the account feels free to
   spend, although part of it must be saved to stay on track. The classic trap is a large savings
   purchase made while a credit card statement is still due before the next salary.
2. **Tracking apps get abandoned.** Too many options, too much input; missed days pile up and
   backfilling a week from memory kills motivation.

So: the app reserves money *before* showing anything as spendable, and never requires backfilling.

## Principles

- One number first: **safe to spend**. Everything else is one tap away.
- Capture in two taps (amount + category). Everything else is optional.
- Missing days are normal. Catch-up is "type what your accounts show now"; the gap becomes
  *Untracked* and is never a blocker.
- Calm, minimal, dark-first UI with big numbers; real delight (animation, colour) only at payday,
  goal movement, streaks.
- Phone and desktop are the same screens, responsive.
- English now; Arabic/RTL-ready (all strings through i18n, logical CSS properties only).

## Version 1 scope

### Accounts
- Types: `cash`, `debit`, `credit`, `wallet` (prepaid provider balance, e.g. internet provider app).
- Each has a currency (EGP, USD, EUR; any ISO code allowed). User has one home currency (default EGP).
- Per-account flag `includeInSpendable` (default: on for home-currency cash/debit, off otherwise).
- Any number of accounts per type. Cash "pockets" (wallet, home drawer, envelope) are separate
  cash accounts; each can be spendable or reserved via `includeInSpendable`; moving money between
  them is a transfer. Accounts list groups by type.
- Credit accounts have a billing mode:
  - `statement` — bank credit card: purchases in a calendar month are due together on day D of
    the next month.
  - `per-purchase` — pay-later balance (e.g. food app credit): each purchase is due N days after
    it was made (default 30), so several due dates can be open at once. Payments settle the oldest
    purchase first. "Coming up" shows the next due date and amount.
  Both modes reserve the full owed amount in safe-to-spend.
- Per-account optional custom exchange rate overriding the daily official rate.
- Credit card: limit, statement = calendar month, due on a configurable day of the next month
  (default 25). Shows: statement due amount + due date, current-cycle unsettled amount, remaining
  limit. A payment to the card is a transfer and settles the oldest statement first.
- The card limit may be secured by a bank certificate: optional fields certificate amount,
  percentage and certificate end date. When set, limit = amount × percentage, and the end date
  appears in "Coming up" as a reminder (the card limit depends on renewing the certificate).
  Full certificate tracking (interest income, principal) is a later version.

### Transactions
- Types: `expense`, `income`, `transfer` (between own accounts, with actual rate when currencies
  differ; never counted as spending), `adjustment` (from catch-up).
- A card purchase is spending on the purchase day.
- Client-generated UUID ids so offline-queued entries are idempotent.
- Categories: sensible defaults, user-editable. Quick entry shows the six most used (frequency,
  weighted by recency); full list behind "more". System category **Untracked**.
- Income categories: salary, freelance, passive (interest/rent), gift/one-off.

### Quick entry
- Amount keypad + six category buttons + Save. Account defaults to last used, date to today.
  Note, account, date behind "more" (currency always follows the account).
- Works offline: entries queue locally (IndexedDB) and upload when online. Rest of app is online-only.
- Save button shows safe-to-spend remaining after this entry.
- If an expense or transfer would make safe-to-spend negative before next salary, warn before saving.

### Catch-up
- Shown when the user returns after ≥ 3 days without activity, and available any time.
- User types current balance per account (credit: amount owed). Difference vs calculated balance is
  recorded as one Untracked `adjustment` per account. Optionally the user splits out remembered big
  spends from the gap; the rest stays Untracked.

### Recurring: bills, subscriptions, income
- Bill: name, amount, currency, schedule (monthly on day N, or every N months/years), default paying
  account, category, fixed or variable. Variable estimate = average of last 3 confirmed payments.
- When due: appears in "Coming up" with a **Paid** button; one tap confirms, amount and account
  editable. Nothing is auto-recorded.
- Wallet-paid bills: topping up the wallet is a transfer; the monthly charge is the expense from the
  wallet. The reserve for that bill is reduced by the wallet balance.
- Subscriptions (e.g. yearly LinkedIn, Udemy): show monthly-equivalent cost in home currency,
  renewal countdown, total yearly and monthly burn. A **set-aside** accrues monthly so the renewal
  is already reserved: `setAside = monthlyEquivalent × months since last renewal`, capped at price.
- Expected income (salary): amount and usual day; used only for forecasting. A new period starts
  only when salary is actually recorded.
- **Item currency can differ from the account currency** (salary agreed in USD but received in an
  EGP account; USD subscription paid from an EGP card). The item keeps its base amount in its own
  currency, so the home-currency value moves with the rate each month. Forecasts convert at the
  current rate. On confirm, the sheet shows both the base amount (item currency) and the amount in
  the account currency, prefilled from the current rate; either can be edited and the other follows
  until the user edits it too. The transaction is recorded in the account currency and keeps the
  original amount and currency for reference. Editing the base amount on the confirm sheet offers
  "update for future months" so a salary change carries forward.
- **Salary flow:** an expected income has a base currency and amount and is linked to a receiving
  account (required). The expected final value is always derived from the selected account: its
  currency and its rate (custom rate first, else daily). Choosing another account, in the item form
  or on the Received sheet, recomputes the expected value in that account's currency. Every form
  that shows the received amount (item form preview, Received sheet, editing the recorded
  transaction later) lets the user overwrite it with the actual amount that arrived.

### Safe to spend (core calculation)
All in home currency:

```
safeToSpend = spendable cash (accounts with includeInSpendable)
            − savings pot balance
            − unpaid bills due before next expected salary (net of wallet balances)
            − credit card owed (statement due + current cycle)
            − subscription set-asides
perDay      = safeToSpend / days until next expected salary (only when daysLeft > 0; omitted when daysLeft ≤ 0)
```

It is balance-based, so catch-up corrects it automatically.

### Payday plan (floor + sweep)
- User sets a **minimum monthly saving** (floor).
- When salary is recorded: (1) **sweep** — whatever safe-to-spend was left just before the salary
  moves into the savings pot (a negative leftover is taken out of the pot); (2) the floor is added
  to the pot; (3) a new period starts. The user sees the plan (bills, card, set-asides, saving,
  remainder) and may adjust the saving amount for this period.
- Salary due today or late (`daysLeft ≤ 0`): the old period continues with no per-day figure; show
  the safe-to-spend total, one line "Salary was expected <date>" with the Received action, and the
  **bridge** (how many days current safe-to-spend covers at the usual daily spend) when spending
  history exists.
- Overspend: safe-to-spend goes negative and shows its cost in goal days
  (`overspend / (average monthly pot growth / 30)`).

### Savings pot and goal
- The pot is virtual (money stays in the bank account) with a ledger of entries:
  `floor`, `sweep`, `manual`, `withdraw`, `invest`.
- `invest` means the saved cash was turned into an asset (for example gold): it leaves the pot, so
  that cash is no longer reserved, but it still counts toward the goal at its purchase cost.
  Goal progress = pot balance + invested total. `withdraw` means the money was taken back for
  spending and reduces progress.
- One goal in v1: name, target amount, target date. Progress = pot balance. Shows projected finish
  date at the average pot growth, and on-track / behind.
- Home shows a thin goal strip.

### Afford check
- User types an amount; app answers **safe / tight / short** with the projected lowest safe-to-spend
  before next salary: `safeToSpend − amount − usualDailySpend × daysLeft`.
  Safe if ≥ 0; tight if `safeToSpend − amount ≥ 0`; otherwise short.

### Exchange rates
- **Enabled currencies:** the user has a list of active currencies (default EGP, USD, EUR; home
  currency always active). Settings shows every currency the rate source offers, with a switch to
  activate it. Pickers everywhere (accounts, recurring items, quick entry) offer only active
  currencies; the API rejects an inactive one. A currency in use by an account or item cannot be
  deactivated.
- Server fetches daily rates from a free no-key public API, stores them, falls back to the last
  known rate. Per-account custom rate overrides.

### Insights
- Spending by category, this period vs previous periods. When the current period is younger than 7
  days (or before any period exists), show the last 30 days instead and label the range plainly.
- Savings rate per period (amount and percentage); chart appears once there are at least two periods.
- Net worth over time (accounts minus card debt, in home currency); chart appears once there are at
  least two monthly points.
- Goal projection.
- Weekly recap (in-app): spent this week so far compared against the same weekdays of last week,
  saved, goal movement, one insight. When last week has no spending on those weekdays but has
  spending on other days, note "no spending on these days last week" instead of showing 0; when the
  account is younger than the previous week, omit the comparison.
- Streak: consecutive weeks with at least one entry or catch-up.

### Home screen
Safe-to-spend hero number, per-day allowance, days to salary, reserved chips (bills, card,
set-asides, saving), goal strip, next three upcoming items with Paid buttons, a large add button.
Navigation: Home, Activity, Plan, Insights, More.

### Onboarding (about two minutes)
1. Accounts with current balances. 2. Salary amount and usual day. 3. Minimum monthly saving
(and optionally the goal). Bills and subscriptions are added later.

### Sign-in and privacy
- Google sign-in and email one-time code (no magic link: Better Auth sends it as a separate email).
- Hide-amounts toggle that blurs every amount in the app.
- All data is strictly per user.

### Notifications (last milestone of v1)
Web push: evening "spent today?" with one-tap "nothing today"; bills, card statement and renewals
a few days before due; certificate end dates (14 days and 1 day before); Friday weekly recap.
- **Lock-screen privacy:** notification text never includes amounts, balances, or account numbers
  (bill and account names are allowed).
- **At-most-once delivery:** a sent-log table unique on `(user_id, kind, dedupe_key)` is claimed
  before sending and updated to `sent` or `failed` afterward, so restarts never send duplicates;
  each reminder is attempted once and a failed attempt is not repeated.
- **12-hour lateness rule:** notifications whose scheduled moment was missed by more than 12 hours
  (e.g. server downtime) are recorded as skipped rather than sent late; daily check-ins are never
  sent after local midnight.
- **No-spend check-ins:** a "Nothing today" check-in (accepted for today or yesterday, idempotent)
  counts as activity toward the weekly streak and suppresses that day's check-in notification. If a
  transaction is later recorded on that day, the check-in is ignored from consideration without
  deleting its row.
- **Endpoint allowlist:** push subscriptions accept only `https://` URLs with no embedded
  credentials whose host matches one of the four known push services (`fcm.googleapis.com`,
  `*.push.services.mozilla.com`, `*.push.apple.com`, `*.notify.windows.com`), capped at 10 devices
  per user.

## Later versions (not in v1)
- Goals with costed items, target dates per goal, optional inflation, assigned assets.
- Gold in grams and karat with a live local price; grams earmarked for a goal;
  "you can buy N grams now" nudge.
- Debts: loans with a repayment schedule that can be linked to a goal; bank loans and instalments;
  rotating savings groups (gam'eya); money lent/borrowed.
- Bank certificates with interest income; property; stocks, funds, crypto (manual price).
- Passkeys / biometric sign-in. Arabic translation. Statement import.

## Technical decisions

- **Stack:** Next.js (App Router, TypeScript, latest stable), PostgreSQL, Drizzle ORM, Better Auth
  (Google + email OTP), Tailwind CSS + shadcn/ui, next-intl, Zod, Vitest. Package manager: pnpm.
- **Shape for a later separate API:** all business rules are pure functions in `src/domain/`
  (no framework imports, unit-tested). Data access in `src/server/`. The UI talks only to versioned
  JSON route handlers under `/api/v1/*`, validated with Zod — no server actions for data mutation —
  so the API can be lifted out unchanged. Server components may read through `src/server/`
  directly; every write and every client-side read goes through `/api/v1`.
- **Money:** integer minor units plus ISO currency code. Never floats. Rates as decimal strings.
- **Dates:** every transaction stores the user's local calendar date (`occurredOn`) plus an
  instant for ordering. All day, month, statement and period logic uses the local date. The user
  setting `timezone` (IANA, taken from the browser, default Africa/Cairo) defines "today" on the
  server. Future-dated transactions are rejected.
- **Transfers across currencies:** sent and received amounts are authoritative; the rate is derived
  from them for display and never used to recompute an amount.
- **Ordering:** the server sets the ordering instant itself; clients send only the local date.
- **Recurring occurrences:** confirm and skip must name the occurrence date and it must equal the
  item's current next-due date, checked under a row lock; a stale sheet gets 409.
- **Home currency change** clears account custom rates (they are quoted against the old home
  currency) and tells the user.
- **Plan integrity:** the pot can never go below zero. Automatic pot entries (floor, sweep) change
  only through their period. The salary transaction that started a period cannot be deleted on its
  own. Archived accounts accept no new postings. Home currency cannot change once a pot, goal or
  period exists. Onboarding runs once.
- **Incomplete numbers:** when an exchange rate needed for safe-to-spend is missing, the result is
  marked incomplete and shown as such; the afford check gives no verdict and payday skips the sweep.
- **Reserves:** a subscription renewing before the next salary is reserved in full; every unpaid
  occurrence of a bill before the next salary is reserved; a wallet that is itself counted as
  spendable does not reduce its bill's reserve.
- **Quick-entry preview** comes from the server as a dry run of the entry, so the warning matches
  the ledger for every kind of entry.
- **Periods:** a period starts when the item marked as salary is confirmed as received. The first
  period has no sweep (existing cash is not swept into savings); later ones sweep the leftover.
- **Limits:** any single amount is at most 10^13 minor units; sums use exact integer arithmetic.
- **Deletes:** transactions are soft-deleted so a replayed create with the same id never
  resurrects them.
- **CSRF:** state-changing `/api/v1` requests must carry a matching `Origin` and JSON content type.
- **Authorisation:** every query is scoped by the session user id inside `src/server/`; route
  handlers never accept a user id from the client.
- **PWA:** web manifest + service worker; offline queue for quick entry only. Queue lives in
  IndexedDB and is replayed on app open and on the `online` event (Background Sync is missing on
  iOS Safari and Firefox, so it is not relied on).
- **Exchange rates source:** Frankfurter v2 (`https://api.frankfurter.dev/v2/rates?base=USD&quotes=EGP`,
  returns `[{date, base, quote, rate}]`; keyless, no quota, includes EGP), fetched once a day.
- **Auth rate limits:** Better Auth's HTTP limiter is on only in production and keeps counters in
  memory by default; keep the email OTP defaults (3 sends per 60 s, 3 attempts per code).
- **Email:** SMTP via environment variables; in development the code is logged to the console.
- **Deployment:** `Dockerfile` (Next standalone output) + `docker-compose.yml` with Postgres;
  migrations run on start. Configuration only through environment variables, documented in
  `.env.example`. Must run behind any HTTPS reverse proxy (service workers and push need HTTPS;
  on a private network `tailscale serve` is enough).

## Build milestones

1. **Foundation** — scaffold, database, auth (Google + email OTP), app shell with navigation,
   dark/light theme, hide-amounts toggle, i18n scaffold, Docker files, licence, README.
2. **Money core** — accounts, categories, transactions, transfers with rates, daily rate fetch,
   quick entry, activity list, credit card statement logic.
3. **Recurring** — bills, subscriptions with set-aside, wallets, expected income, "Coming up".
4. **Plan** — safe-to-spend, payday plan with floor + sweep, pot and goal, afford check, catch-up,
   onboarding, home screen.
5. **Insights and retention** — insights, weekly recap, streak, celebratory moments, PWA with
   offline entry queue.
6. **Notifications** — web push and its scheduler.

Each milestone ends with: type-check, lint, unit tests for new domain rules, and a production build
passing.
