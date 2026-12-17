# Changelog

All notable changes to Pocket Assist are listed here. The project follows
[Semantic Versioning](https://semver.org/); versions before 1.0.0 were development milestones.

## [1.0.1] - 2026-12-17

Found while setting the app up for real, on a laptop behind Tailscale with a phone as the client.

### Fixed
- **The Docker image builds again.** `docker compose up --build` stopped with
  `BETTER_AUTH_SECRET must be set…` because the build checked for a secret that only exists at
  run time. Nothing changes for an image that is already running.

### Documentation
- Docker setup now says what tripped me up: email (SMTP) is required in the container,
  `BETTER_AUTH_URL` needs the port when it is not 443, and a production copy should live in its
  own clone, away from a development checkout.
- New sections for backing up, restoring and updating to a new release.
- How to generate VAPID keys without Node.js on the host.
- HSTS advice corrected: `tailscale serve` cannot add headers.

## [1.0.0] - 2026-12-17

The first version I consider complete enough to rely on. No new screens: this release is the
result of using the app for a simulated month and fixing what got in the way.

### Changed
- **Late salary**: when the salary is due today or overdue, Home no longer shows a per-day figure.
  It shows what is safe to spend, when the salary was expected, and roughly how many days the
  money covers at your usual spending.
- **Can I afford it?** shows its working in four lines that add up, and "Tight" now says plainly
  how much you would run short by.
- **Payday sheet** starts with what you had before the salary, so its lines add up to the result.
- **Quick entry**: the account is a one-tap picker above the keypad; an unsaved expense or income
  survives a reload or the Back button and is offered again; Back closes the sheet.
- **Skip this time** sits next to Paid and Received. A salary cannot be skipped.
- **Catch-up** shows, before you finish, how much of each difference will be recorded as
  Untracked.
- **Insights** uses the last 30 days while the first period is under a week old, and hides charts
  that have a single point.
- Certificate fields on a credit account are tucked into an optional section.
- Plainer words: "Minimum monthly saving", "Credit owed", "Monthly equivalent", "Record money
  invested", "Reserved for renewals".

### Fixed
- The weekly recap no longer shows "EGP 0.00 last week" when last week's spending fell on other
  weekdays, and does not compare against a week before you started.
- Amounts above the limit are stopped while typing, with a clear message, for every currency.
- A date in the future gets one clear message.
- Long names no longer run over amounts.
- The add button no longer covers the last row of a list on a phone.

### Upgrading
- From 0.5.0 or later: `pnpm db:migrate`, nothing else.
- From 0.4.x: if the migration stops with `periods_user_start_date_uidx ... is duplicated`, your
  data has two salary periods that start on the same day, which 0.4.x allowed by mistake. Delete
  the salary entry you recorded twice in 0.4.x before upgrading, or open an issue and I will help.

## [0.6.0] - 2026-12-17

Reminders. This completes the feature set planned for 1.0.

### Added
- **Push notifications**, switched on per device under *More → Notifications*:
  an evening "spent anything today?" check-in, bills and renewals a few days before and on the
  day, card payments due, the end date of a certificate that backs a credit limit, and the weekly
  recap on Friday. Each kind has its own switch; the check-in and recap times and the number of
  days before a bill are yours to set.
- **"Nothing today"**: one tap on the notification, or on Home in the evening, records a day with
  no spending. It counts toward your weekly streak.
- A "send a test notification" button, and a list of the devices that receive notifications.

### Good to know
- Notification text never contains an amount or a balance, because it shows on the lock screen.
- A reminder is attempted once. If the server was down for more than twelve hours when it was
  due, or the delivery fails, it is not sent late.
- On iPhone and iPad, notifications only work after the app is added to the home screen.
- The server needs a VAPID key pair (`pnpm exec web-push generate-vapid-keys`). Without one the
  app works as before and says notifications are not set up.
- Reminders are sent by the app itself every five minutes; set `NOTIFICATIONS_SCHEDULER=off` if
  you run more than one copy.

## [0.5.0] - 2026-12-17

Insights, a weekly recap and offline quick entry.

### Added
- **Insights**: spending by category against your previous periods, savings rate per salary
  period, net worth over time, and a "what if I saved more" slider for the goal date.
- **Weekly recap** on Home from Friday to Sunday: what you spent compared with the same days last
  week, what you saved, and how far the goal moved.
- **Streak** of weeks with at least one entry, and a small celebration at 25, 50, 75 and 100% of
  the goal and at 4, 12, 26 and 52 weeks.
- **Install as an app**: a web app manifest and a service worker, so Pocket Assist can be added to
  a phone's home screen.
- **Offline quick entry**: log an expense or income with no connection, even from a cold start.
  Entries wait on the device and are sent one by one when you are back online. An entry the server
  refuses is kept and shown for you to correct or discard; nothing is dropped silently.

### Changed
- While offline, Home and Insights say when their figures were last loaded, and actions that need
  a connection are switched off with an explanation.
- The first save of an online expense or transfer waits for the "left after" check; income shows
  it too.
- With amounts hidden, charts, bars and progress are replaced by a placeholder, not just the
  labels.

### Fixed
- Offline data is tied to the signed-in person: a different account on the same device never sees
  or sends someone else's queued entries, and signing out clears them only after the sign-out
  succeeded.
- A missing exchange rate marks only the figures that depend on it as incomplete, in Insights and
  the recap as well.
- An overdue bill reserves every unpaid occurrence, however many there are.
- Only one period can start on a given date, and the date of the salary entry that started a
  period cannot be changed.
- An archived credit account cannot be edited into owing money.

## [0.4.1] - 2026-12-17

A correctness release for the plan. If you installed 0.4.0, update.

### Fixed
- Safe-to-spend no longer shows a confident number when an exchange rate it needs is missing; it is
  marked incomplete and the afford check gives no verdict.
- The payday sheet, the home screen and a repeated request now always show the same figures.
- The overspend warning in quick entry covers transfers between currencies, card payments and
  wallet top-ups, because the preview is now a server-side dry run of the entry.
- A subscription renewing before the next salary is reserved in full, and every unpaid occurrence
  of an overdue bill is reserved.
- A wallet counted as spendable no longer reduces its own bill's reserve.
- The goal projection accounts for withdrawals and stops promising a date when savings are not
  growing.
- The savings pot can no longer go below zero, the salary entry that started a period cannot be
  deleted on its own, onboarding runs once, and archived accounts accept no new entries.
- Catch-up refuses to overwrite activity recorded after the form was opened.
- "Salary expected today" instead of "1 day to salary" on the day itself.

### Added
- "Moved to an asset" for the savings pot: cash you turned into gold or another asset leaves the
  pot but keeps counting toward your goal.

### Changed
- The home currency is locked once you have a pot entry, a goal or a period.

## [0.4.0] - 2026-12-17

First public release. It bundles the first four development milestones.

### Foundation
- Next.js App Router app with PostgreSQL (Drizzle) and Docker Compose setup.
- Sign-in with an emailed one-time code, optional Google sign-in.
- Responsive shell (bottom navigation on phones, side navigation on desktop), dark and light themes.
- Hide-amounts toggle that blurs every figure in the app.
- English strings through next-intl, with layout ready for right-to-left languages.

### Money core
- Accounts: cash, debit, prepaid wallet and credit, each in its own currency.
- Credit accounts with either a monthly statement or a due date per purchase; optional limit
  derived from a certificate that backs the card.
- Expenses, income and transfers, including transfers between currencies.
- Daily exchange rates with a per-account custom rate.
- Two-tap quick entry and an activity list with filters, editing and delete.

### Recurring
- Bills (fixed or variable), subscriptions and expected income with a *Coming up* list.
- Confirm, adjust or skip each occurrence; nothing is recorded automatically.
- Subscription monthly cost, yearly burn and renewal set-asides.
- Income agreed in one currency and received in another.
- Choose which currencies are available in the app.

### Plan
- Safe-to-spend with a full breakdown and a per-day allowance.
- Payday plan: leftover sweep, minimum saving, adjustable per period.
- Savings pot, one goal with a projected finish date, and an afford check.
- Catch-up by entering current balances.
- Three-step onboarding and the home screen.

[1.0.1]: https://github.com/AbdallaM-Ibrahim/pocket-assist/releases/tag/v1.0.1
[1.0.0]: https://github.com/AbdallaM-Ibrahim/pocket-assist/releases/tag/v1.0.0
[0.6.0]: https://github.com/AbdallaM-Ibrahim/pocket-assist/releases/tag/v0.6.0
[0.5.0]: https://github.com/AbdallaM-Ibrahim/pocket-assist/releases/tag/v0.5.0
[0.4.1]: https://github.com/AbdallaM-Ibrahim/pocket-assist/releases/tag/v0.4.1
[0.4.0]: https://github.com/AbdallaM-Ibrahim/pocket-assist/releases/tag/v0.4.0
