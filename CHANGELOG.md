# Changelog

All notable changes to Pocket Assist are listed here. The project follows
[Semantic Versioning](https://semver.org/); anything before 1.0.0 may still change shape.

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

[0.5.0]: https://github.com/AbdallaM-Ibrahim/pocket-assist/releases/tag/v0.5.0
[0.4.1]: https://github.com/AbdallaM-Ibrahim/pocket-assist/releases/tag/v0.4.1
[0.4.0]: https://github.com/AbdallaM-Ibrahim/pocket-assist/releases/tag/v0.4.0
