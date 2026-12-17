# Pocket Assist

Open-source, self-hostable personal money tracker built around one question: **what is safe to spend right now?**

I built it because every budgeting app I tried asked for too much input and fell apart the first
week I stopped logging. Pocket Assist reserves money for bills, card payments and savings *before*
it shows anything as spendable, and it never asks you to backfill missed days.

> Status: 1.0 and in daily use. See the [changelog](./CHANGELOG.md) for what each release changed.

## What it does

- **Safe to spend** — one number on the home screen: spendable cash minus your savings pot, bills
  due before the next salary, credit owed, and money reserved for renewals before salary. Also shown
  per day while days remain until salary.
- **Two-tap entry** — amount, category, done. Everything else is optional.
- **Catch-up instead of backfilling** — after a few quiet days, type what your accounts show now.
  The gap is recorded as *Untracked* and you move on.
- **Payday plan** — when salary lands, anything left over from last month is moved to savings, your
  minimum monthly saving is set aside, and the rest becomes the new safe-to-spend.
- **Accounts in several currencies** — cash pockets, debit, prepaid wallets, credit cards with a
  monthly statement, and pay-later balances where each purchase has its own due date. Daily
  exchange rates, with your own rate per account when the bank's differs.
- **Bills, subscriptions and expected income** — nothing is recorded automatically; due items show
  up in *Coming up* and one tap confirms or skips them. Yearly subscriptions show their monthly
  equivalent and save toward the next renewal so renewals don't surprise you.
- **Salary in another currency** — keep the base amount in, say, USD and record what actually
  arrived in your local account each month.
- **One savings goal** with a projected finish date, and a "can I afford it?" check before big
  purchases.
- **Insights, weekly recap and streaks** — spending by category compared to prior periods, savings
  rate per period, net worth over time, live goal what-if projections, a weekly recap card, and a
  quiet weekly streak.
- **Hide amounts** with one tap when someone is looking at your screen.
- **Installable PWA with offline quick entry** — add to your phone's home screen and log expenses
  or income offline; entries queue locally and sync automatically when you reconnect.
- **Web Push notifications** — evening "spent today?" check-ins with one-tap "Nothing today",
  upcoming bills, renewals, card due dates, certificate end dates, and Friday weekly recaps — with
  no amounts or balances ever shown on lock screens.

## Installing on a phone & offline support

Pocket Assist ships a Web App Manifest (`/manifest.webmanifest`) and a service worker (`/sw.js`):

- **HTTPS (or `localhost`) is required:** browsers only allow installing a PWA and registering a
  service worker over HTTPS (or `http://localhost` for local testing). In production, serve Pocket
  Assist behind an HTTPS reverse proxy such as `tailscale serve`, Caddy, or Nginx.
- **Installing on iPhone / iPad (Safari):** open your Pocket Assist URL in Safari, tap the **Share**
  button, and choose **Add to Home Screen**.
- **Installing on Android (Chrome / Edge / Firefox):** open your Pocket Assist URL, open the browser
  menu, and tap **Install app** or **Add to Home screen**.
- **What works offline:** **Quick entry** for expenses and income. On every authenticated load,
  Pocket Assist caches your active accounts, categories, ranked quick-entry categories, timezone,
  and last safe-to-spend reference in IndexedDB on your device. If you go offline (including a cold
  start via `/offline`), Quick entry uses that local cache for the last verified user on this
  device, derives today's date from your cached timezone, queues entries locally, and replays them
  one by one in order once your session is verified back online. Transfers, Activity, Plan, and
  Insights require a connection; Home and Insights show their last loaded timestamp while offline
  and disable actions that need a connection. API responses and authenticated HTML pages are never
  cached by the service worker.

## Notifications

Pocket Assist supports optional Web Push notifications:

- **What you get:** an evening "spent anything today?" check-in (with **Add spending** and one-tap **Nothing today** actions), reminders ahead of and on the day for bills, subscriptions, expected income, and credit card payments, 14-day and 1-day reminders for credit-limit certificate end dates, and a Friday weekly recap when you had activity that week. Notification text never includes amounts, balances, or account numbers.
- **Server setup (VAPID keys):** generate a key pair once with:
  ```bash
  pnpm exec web-push generate-vapid-keys
  ```
  If you only run the Docker image and have no Node.js on the host, the same command works in a
  throwaway container: `docker run --rm node:24-alpine npx --yes web-push generate-vapid-keys`.
  Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` (e.g. `mailto:you@example.com` or your `https://` origin) in `.env`. When these variables are omitted, the app runs normally without push notifications.
- **How to enable:** open *More → Notifications* and tap **Enable notifications on this device**. Browser permission is requested only after you press that button.
- **HTTPS requirement:** browsers require HTTPS (or `http://localhost` for local development) for service workers and Web Push.
- **iPhone / iPad requirement:** on iOS and iPadOS, Web Push only works after adding Pocket Assist to your Home Screen (Safari → **Share** → **Add to Home Screen**) and opening the installed app.
- **Scheduler switch:** an in-process scheduler checks for due notifications every 5 minutes under a PostgreSQL advisory lock; each reminder is attempted once and a failed attempt is not repeated. Set `NOTIFICATIONS_SCHEDULER=off` if you run multiple replicas or prefer an external trigger.

## How do I…

- **…start?** Sign in, then follow the three onboarding steps: accounts and balances, expected
  salary, minimum monthly saving.
- **…log a purchase?** Press **+**, type the amount, tap a category, save.
- **…catch up after a break?** *More → Catch up*, enter current balances. Optionally name the big
  spends you remember.
- **…pay a bill?** Tap **Paid** next to it on Home or Plan, adjust the amount if it differs.
- **…skip a bill this time?** Tap **Skip this time** next to the due item on Home or Plan and confirm
  to move it to the next due date without recording a transaction.
- **…record my salary?** Tap **Received** on the salary item. If it is paid in another currency,
  edit the received amount to what really landed.
- **…handle a late salary?** Leave it unconfirmed until it arrives. Your current period continues and
  Home shows your safe-to-spend total, when salary was expected (with a **Received** button), and
  how many days your balance covers once you have spending history.
- **…use another currency?** *More → Currencies*, switch it on, then create an account in it.
- **…check a big purchase?** *Plan → Can I afford it?*

See [docs/SPEC.md](./docs/SPEC.md) for the full product specification and roadmap, and
[CHANGELOG.md](./CHANGELOG.md) for what changed in each release.

## Tech Stack

- **Framework:** Next.js (App Router, TypeScript strict, standalone output)
- **Database:** PostgreSQL + Drizzle ORM
- **Auth:** Better Auth (Email OTP + optional Google OAuth)
- **UI:** Tailwind CSS, shadcn/ui, `next-themes` (dark-first with light option)
- **i18n:** `next-intl` (English, RTL-ready with logical CSS properties)
- **Validation & Testing:** Zod, Vitest
- **Package manager:** pnpm

## Development Setup

### Prerequisites

- Node.js 22+ (developed on Node 26; the Docker image runs Node 24)
- pnpm 12+
- Docker (for local PostgreSQL)

### 1. Configure environment variables

Copy `.env.example` to `.env` and set `BETTER_AUTH_SECRET` (e.g., `openssl rand -base64 32`) and a URL-safe `POSTGRES_PASSWORD` (e.g., `openssl rand -hex 24`, since Docker Compose interpolates it directly into `DATABASE_URL`):

```bash
cp .env.example .env
```

### 2. Start PostgreSQL

```bash
docker compose up -d postgres
```

### 3. Install dependencies and run migrations

```bash
pnpm install
pnpm db:migrate
```

### 4. Start the development server

```bash
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000). When `SMTP_HOST` is not set, 6-digit email sign-in codes are logged to the server console.

### Useful commands

```bash
pnpm typecheck     # TypeScript strict check
pnpm lint          # ESLint
pnpm test          # Vitest unit tests
pnpm build         # Production Next.js build (standalone)
pnpm db:generate   # Generate Drizzle SQL migrations after schema changes
pnpm db:migrate    # Apply pending SQL migrations
```

### Running the standalone production build locally

Because `next.config.ts` uses `output: "standalone"`, run the generated standalone server rather than `next start`:

```bash
pnpm build
cp -r public .next/standalone/ && cp -r .next/static .next/standalone/.next/
node .next/standalone/server.js
```

## Running with Docker

Build and start both PostgreSQL and the app container (database migrations run automatically on container start):

```bash
cp .env.example .env
# Edit .env: set POSTGRES_PASSWORD (URL-safe, e.g. `openssl rand -hex 24`),
# BETTER_AUTH_SECRET (at least 32 chars), BETTER_AUTH_URL, and the SMTP_* settings.
docker compose up -d --build
```

Things to know before the first run:

- **Email is required.** The container always runs in production mode, where sign-in codes are
  never printed to the console. Without `SMTP_HOST` nobody can sign in.
- **`BETTER_AUTH_URL` must match the address in your browser exactly**, including the port when it
  is not 443 — for example `https://my-host.example.ts.net:8443`.
- **Keep it apart from a development checkout.** Compose names its containers, volume and network
  after the folder, and both setups read `.env`. Use a separate clone for the copy you rely on (for
  example `~/apps/pocket-assist`), and set `POSTGRES_PORT` / `APP_PORT` if the defaults are taken.

Both Postgres and the app bind to `127.0.0.1` by default (overridable via `POSTGRES_BIND_HOST` and `APP_BIND_HOST`). In production, place the app behind an HTTPS reverse proxy — only the proxy should reach the app port — and set `BETTER_AUTH_URL` to your public HTTPS origin. With `tailscale serve` that is one command, and the app stays inside your tailnet:

```bash
tailscale serve --bg --https=443 http://127.0.0.1:3000
```

If your proxy can add response headers (Caddy, Nginx), set `Strict-Transport-Security` (HSTS) there. `tailscale serve` cannot add headers, so that setup runs without HSTS.

### Backing up and restoring

All your data lives in the PostgreSQL volume. Take a dump before every update, and on a schedule
(cron or a systemd timer) to a disk other than the one the database is on:

```bash
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' \
  > pocket-assist-$(date +%F).dump
```

Restoring replaces the current data with the contents of the dump:

```bash
docker compose stop app
docker compose exec -T postgres sh -c \
  'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner' \
  < pocket-assist-2026-12-17.dump
docker compose start app
```

### Updating to a new release

```bash
# 1. back up (see above), then:
git fetch --tags
git checkout v1.0.1                # the release you are moving to
docker compose up -d --build       # migrations run when the container starts
docker compose logs app --tail 20  # expect "Database migrations completed."
```

Then open the app: you should still be signed in and Home should show the same numbers. If you use
notifications, send yourself a test from *More → Notifications*.

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `POSTGRES_PASSWORD` | Yes (Docker) | — | URL-safe PostgreSQL password (e.g. `openssl rand -hex 24`) |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string |
| `BETTER_AUTH_SECRET` | Yes | — | Random secret (≥ 32 chars) used by Better Auth to sign sessions |
| `BETTER_AUTH_URL` | Yes | `http://localhost:3000` | Public base URL of the app |
| `GOOGLE_CLIENT_ID` | No | — | Google OAuth client ID (omit to hide Google sign-in) |
| `GOOGLE_CLIENT_SECRET` | No | — | Google OAuth client secret |
| `SMTP_HOST` | Yes (prod, Docker) | — | SMTP server hostname (omit in dev to log OTP codes to console) |
| `SMTP_PORT` | No | `587` | SMTP server port |
| `SMTP_SECURE` | No | `false` | Use TLS (`true` for port 465; `requireTLS` is enforced in prod when `false`) |
| `SMTP_USER` | No | — | SMTP username |
| `SMTP_PASS` | No | — | SMTP password |
| `SMTP_FROM` | No | `Pocket Assist <noreply@example.com>` | Sender address for sign-in emails |
| `VAPID_PUBLIC_KEY` | No | — | Web Push VAPID public key (omit VAPID vars to disable push) |
| `VAPID_PRIVATE_KEY` | No | — | Web Push VAPID private key (kept server-side only) |
| `VAPID_SUBJECT` | No | — | VAPID contact URI (`mailto:` or `https:`) |
| `NOTIFICATIONS_SCHEDULER` | No | — | Set to `off` to disable the in-process notification scheduler |

## License

GNU Affero General Public License v3.0 — see [LICENSE](./LICENSE).
