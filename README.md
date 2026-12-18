# MSW Portfolio – Website + Backend

## Structure
- `index.html`, `updates.html`, `login.html`, `account.html` (visitor dashboard), `forgot-password.html`, `reset-password.html`, `verify-email.html`, `style.css`, `js/` – public website
- `backend/` – Node.js / Express 5 / PostgreSQL API
- `backend/src/admin/` – administrator dashboard (served by the backend at `/admin`): messages, users, testimonials, contributions, **Analytics**, **Services** and **Updates**
- `backend/src/extra-routes.ts` – analytics, CSV export, services listing and visitor-dashboard APIs
- `backend/src/updates-routes.ts` – permission-gated homepage updates and media uploads

## First-time setup
```bash
cd backend
npm install
cp .env.example .env        # then fill in every value
npm run db:setup            # creates / updates all tables (idempotent)
npm run create-admin        # creates the administrator account
npm run dev                 # http://localhost:3000
```
Serve the static site with any static server (e.g. VS Code Live Server on port 5500).
`js/config.js` points the pages at `http://<same host>:3000` locally; in production set
`<meta name="api-origin" content="https://api.your-domain.com">` in each page's `<head>`
(or host site and API on the same origin behind a reverse proxy).
When a page is opened directly from `file://`, the frontend uses the local API for public
homepage settings and updates only; account and administrator features should be accessed
through an HTTP-served page.

## Production checklist
1. `NODE_ENV=production`, strong `SESSION_SECRET`, `DB_SSL=true` if your database requires TLS.
2. `CORS_ORIGINS` = your exact site origin(s); `FRONTEND_URL` = site URL (used in reset emails).
   Set `API_PUBLIC_URL` to the public backend origin when frontend and API are on separate
   domains; receipt emails use it to load the uploaded site logo. If unset, the API origin
   in `MPESA_CALLBACK_URL` is tried before `FRONTEND_URL`.
3. If the site and API are on **different** domains, session cookies need `SameSite=None; Secure`;
   the simplest fix is to serve both under one domain via a reverse proxy.
4. Daraja: set `MPESA_CALLBACK_SECRET` and use it in
   `MPESA_CALLBACK_URL=https://your-domain/api/webhooks/daraja?token=<that secret>`.
   Callback requests are rejected when the secret is missing or invalid.
5. Resend: point the webhook at `/api/webhooks/resend` and set `RESEND_WEBHOOK_SECRET`.
6. Run `npm run migrate:coffee-daraja` before deploying the updated API to an existing database.
7. `npm run build && npm start`; run from the `backend/` folder (the admin files and schema
   are read from `backend/src`). Monitor `/healthz`.

## Upgrading an existing database
Run `npm run db:setup` once after updating: it adds `users.email_verified_at` and the
`email_verification_tokens` / `password_reset_tokens` tables without touching existing data.
It also creates the separate `public_site_settings` and `homepage_updates` tables, and adds
the `manage_updates` key to the administrator permission allowlist. Existing user, payment,
and content rows are preserved. For a Daraja-only deployment, `npm run migrate:coffee-daraja`
adds the M-Pesa request-key column and unique index needed to make payment retries idempotent.

## Admin dashboard (`/admin`)
- **Analytics** – KPI cards with period-over-period change, interactive revenue/count chart,
  payment-status donut, user and message growth, top contributors, pipelines, live activity feed,
  CSV export (contributions, messages, users, testimonials) and a "Reconcile payments" button.
- **Services** – add, edit, hide/show and delete the services shown on the public site.
- **Updates** – delegated administrators granted **Manage Updates** can create, edit, publish,
  unpublish and delete homepage updates. Posts support plain text and one optional image
  (PNG/JPEG/WebP, 8 MB maximum) or video (MP4/WebM, 50 MB maximum). Images are normalized to
  WebP and media is stored under `assets/updates/`. Published posts appear in the homepage feed
  and on the dedicated `/updates.html` page.
- **Super Admin Settings** – manage homepage social links, publish/unpublish homepage cards and
  support sections, update the public map location, and upload or remove the site-wide logo.
  Uploaded logos are stored as optimized WebP files in `assets/site-settings/`; the MSW mark is
  retained as the fallback. Run `npm run db:setup` when deploying this feature so its isolated
  settings table is created.

## Visitor dashboard (`account.html`)
Tabs: Overview (stats, edit name), Testimonials (submit, edit, delete), My Messages and
Contributions (shown only after the email address is verified), Security (change password,
sign out other devices, delete account) plus a dark-mode toggle.
