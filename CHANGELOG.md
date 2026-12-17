# Changelog

All notable changes to Pocket Assist are listed here. The project follows
[Semantic Versioning](https://semver.org/); anything before 1.0.0 may still change shape.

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

[0.4.0]: https://github.com/AbdallaM-Ibrahim/pocket-assist/releases/tag/v0.4.0
