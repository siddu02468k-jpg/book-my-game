# Production Deployment Guide: GitHub, Managed PostgreSQL & Render

This guide describes how to deploy **Book My Game** safely as a unified production web service with managed PostgreSQL and verified environment secrets.

---

## 1. Architecture & Pre-Deployment Guarantees
- **Unified Web Service**: Express serves `/api/*` and the compiled Vite frontend (`frontend/dist`) from a single domain (`npm start` -> `node backend/dist/server.js`).
- **Fail-Fast Production Startup (`backend/src/config/env.ts`)**: When `NODE_ENV=production`, the server aborts startup cleanly unless:
  - `JWT_SECRET` is configured and at least **32 characters** long (no fallback secrets generated).
  - `GOOGLE_CLIENT_ID` is configured for verified Google Identity authentication.
  - `DATABASE_URL` is configured for PostgreSQL persistence. *(Do **not** enable `ALLOW_JSON_FALLBACK=true` in production.)*
- **Database Migrations Included**: `backend/db/schema.sql` and `backend/src/db/` migration utilities are tracked in the repository (ensure `.gitignore` preserves `!backend/db/*.sql`) and bundled during `npm run build`.

---

## 2. Required Production Environment Variables

Configure these in Render (**Environment** tab) without committing `.env` files or exposing secrets:

| Variable | Required | Description |
| :--- | :--- | :--- |
| `NODE_ENV` | Yes | Must be `production` |
| `PORT` | Yes | `10000` on Render |
| `DATABASE_URL` | **Yes** | Managed PostgreSQL connection string (Render Postgres / Neon / Supabase) |
| `JWT_SECRET` | **Yes** | Random secret >= 32 characters (e.g. `openssl rand -hex 32`) |
| `GOOGLE_CLIENT_ID` | **Yes** | Official Google OAuth 2.0 Web Client ID |
| `ADMIN_EMAILS` | **Bootstrap** | Comma-separated initial administrator email(s) used **only** on first-time account creation (or use `npm run admin:bootstrap -- <email>`) |
| `BACKUP_ENCRYPTION_KEY` | Recommended | Random secret >= 32 characters for AES-256-GCM full encrypted recovery backups (`db:backup:full` / `/api/admin/recovery/*`) |
| `FRONTEND_URL` | Recommended | Explicit HTTPS origin (e.g. `https://book-my-game.onrender.com`) |
| `DATABASE_CA_CERT` | Optional | CA certificate PEM or file path for managed PostgreSQL TLS verification (`rejectUnauthorized: true` by default) |
| `RAZORPAY_KEY_ID` | For Razorpay | Live/test Razorpay Key ID (`rzp_test_*` for staging, `rzp_live_*` for production) |
| `RAZORPAY_KEY_SECRET` | For Razorpay | Razorpay API secret |
| `RAZORPAY_WEBHOOK_SECRET` | For Webhooks | Razorpay webhook HMAC secret for `POST /api/payments/webhook` |

*(Do not enter placeholder or fake credentials in production. Leave Razorpay variables empty only if intentionally running Direct UPI UTR manual confirmation mode.)*

---

## 3. Managed PostgreSQL Setup & Migration

1. Provision a managed PostgreSQL instance (Render PostgreSQL / Neon / Supabase) with `btree_gist` extension support.
2. Back up any pre-existing JSON store before migrating:
   ```bash
   cd backend
   npm run db:backup:full
   ```
3. Set `DATABASE_URL` (and `DATABASE_CA_CERT` if required by your DB host). PostgreSQL enforces strict certificate verification (`rejectUnauthorized: true`) by default.
4. Build and run the schema + non-destructive migration (`schema.sql` + `ON CONFLICT DO NOTHING`):
   ```bash
   cd backend
   npm run build
   npm run db:migrate
   ```
   Verify `schema_migrations`, table creation, and row counts reported by `db:migrate`.
5. If an administrator account already existed before setting `ADMIN_EMAILS`, promote them explicitly via CLI:
   ```bash
   cd backend
   npm run admin:bootstrap -- admin@yourdomain.com
   ```

---

## 4. Render Web Service Configuration

| Setting | Value |
| :--- | :--- |
| **Runtime** | `Node` |
| **Build Command** | `npm run install:all && npm run build` |
| **Start Command** | `npm start` |
| **Health Check Path** | `/api/health` |

Verify after deploy:
- `GET https://<your-domain>/api/health` returns HTTP `200` with `"database": { ..., "backendType": "postgres", "connected": true }`.
- Unauthenticated `GET /api/admin/overview` and `GET /api/owner/venues` return HTTP `401`.
