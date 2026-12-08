# Book My Game — PostgreSQL Architecture, Migration, Backup & Recovery Guide

## 1. Database Architecture
Book My Game supports dual-mode persistence via `backend/src/db/store.ts`:
- **PostgreSQL (`PostgresStore`, `backend/src/db/postgresStore.ts`)**: Selected automatically whenever `DATABASE_URL` is configured (required when `NODE_ENV=production`). Uses `pg.Pool` with strict TLS verification (`rejectUnauthorized: true`, optional custom `DATABASE_CA_CERT`), SQL `SERIALIZABLE` transactions, row-level `FOR UPDATE` locks, atomic webhook claiming (`claimAndProcessWebhook`), and the `btree_gist` exclusion constraint (`no_overlapping_active_slots`) to prevent double-booking across multiple server instances.
- **Atomic Local JSON (`JsonStore`, `backend/src/db/jsonStore.ts`)**: Used only in non-production development/testing when `DATABASE_URL` is unset, writing via `data.json.tmp` -> `data.json` atomic rename.

### Core Tables (`backend/db/schema.sql`)
- `users`: Player, Facility Owner, and Administrator accounts (`email UNIQUE`, `token_valid_after`, role CHECK constraint).
- `login_logs`: Sign-in audit trail (`user_id`, `email`, `role`, verification indicators).
- `sports`: Active sport categories (`slug UNIQUE`).
- `venues`: Turf facilities (`owner_id REFERENCES users(id)`, verification gate, pricing, operating hours, 5% commission balance & threshold lock).
- `bookings`: Reservations (`venue_id REFERENCES venues(id)`, unique `booking_ref`, `utr_reference`, `razorpay_order_id`, `razorpay_payment_id`, `guest_access_token_hash`, `razorpay_order_amount_paise`, `razorpay_currency`, `processed_refund_ids`, `requires_admin_resolution`, refund & hold timestamps, and `no_overlapping_active_slots` `EXCLUDE USING gist`).
- `reviews`: Verified player ratings & reviews (`venue_id REFERENCES venues(id)`).
- `commission_ledger`: Append-only financial ledger (`accrual`, `reversal`, `settlement`).
- `settlements`: Owner commission settlements (`UNIQUE (venue_id, reference)` prevents duplicate settlement references).
- `admin_audit_logs`: Immutable log of administrative actions.
- `processed_webhooks`: Transactional idempotency table (`event_id PRIMARY KEY`).
- `revoked_tokens`: Persisted JWT `jti` revocation list surviving server restarts.
- `schema_migrations`: Tracks applied schema versions.

---

## 2. Migration Process (`data.json` -> Managed PostgreSQL)

1. **Back up existing JSON data**:
   ```bash
   cd backend
   npm run db:backup:full
   ```
   *(In addition, `npm run db:migrate` creates an automatic timestamped copy in `backend/backups/`.)*
2. **Set `DATABASE_URL`**, `JWT_SECRET` (>= 32 chars), `GOOGLE_CLIENT_ID`, and `BACKUP_ENCRYPTION_KEY` (>= 32 chars) in `backend/.env` or Render Environment.
3. **Build and apply schema + migrate existing records**:
   ```bash
   cd backend
   npm run build
   npm run db:migrate
   ```
   `db:migrate` applies `backend/db/schema.sql` idempotently (`CREATE TABLE IF NOT EXISTS`, `CREATE EXTENSION IF NOT EXISTS btree_gist`, idempotent `ALTER TABLE` + `EXCLUDE USING gist`), records `schema_migrations`, and imports `backend/data.json` using `ON CONFLICT DO NOTHING` inside a single SQL transaction.
4. **Verify migration**:
   Confirm row counts printed by `db:migrate` and verify `GET /api/health` returns `"backendType": "postgres", "connected": true`.

---

## 3. Two-Tier Backup Architecture

### A. Sanitized Export (Administrative Sharing)
- **Endpoint**: `GET /api/owner/backup/export` *(requires `requireAdmin`)* or CLI `npm run db:backup`.
- **Behavior**: Masks `governmentIdNumber`, `bankAccountNumber`, and `bankIfsc`; redacts `ownershipDocProof`; omits `passwordHash`, `googleId`, `ipAddress`, `userAgent`, `guestAccessTokenHash`, and `revokedTokens`.
- **Restore**: `POST /api/owner/backup/restore` (`requireAdmin`) or CLI `npm run db:restore -- <file>`. Intended for non-destructive seeding/import of sanitized records (`ON CONFLICT DO NOTHING`); does **not** restore revoked tokens or unmasked KYC/Google associations.

### B. Full Encrypted Recovery Backup (Disaster Recovery Only)
- **Encryption & Key**: Protected with **AES-256-GCM** using `BACKUP_ENCRYPTION_KEY` (>= 32 chars) via `scryptSync` per-archive random 16-byte salt and 12-byte IV (`backend/src/utils/backupCrypto.ts`).
- **Access Control**: Restricted strictly to `requireAdmin` at `GET /api/admin/recovery/backup` & `POST /api/admin/recovery/restore`, and operator CLI `npm run db:backup:full` / `npm run db:restore:full -- <file>`. Never exposed through public or `/api/owner/*` endpoints.
- **Complete Contents Preserved Unmasked**: Preserves full `users` (including `googleId`, `role`, `tokenValidAfter`), unmasked `venues` (KYC & bank fields), `bookings` (including `guestAccessTokenHash`, `processedRefundIds`, `razorpayOrderAmountPaise`), `reviews`, `commissionLedger`, `settlements`, `loginLogs`, `adminAuditLogs`, `processedWebhooks`, **and `revokedTokens`** (`revoked_tokens`) so revoked sessions remain invalid after disaster recovery.

---

## 4. Disaster Recovery Procedures

### Option A: Encrypted Full Recovery Archive (`db:restore:full`)
1. Ensure `BACKUP_ENCRYPTION_KEY` matches the key used to create the `.enc.json` archive.
2. Run:
   ```bash
   cd backend
   npm run db:restore:full -- backups/db-full-recovery-YYYY-MM-DDTHH-MM-SS.enc.json
   ```
   Or upload the archive envelope to Admin-only `POST /api/admin/recovery/restore`.

### Option B: PostgreSQL Native `pg_dump` / `pg_restore`
```bash
# Backup
pg_dump "$DATABASE_URL" --format=custom --no-owner --no-privileges --file="bmg-$(date +%F).dump"

# Restore
pg_restore --clean --if-exists --no-owner --no-privileges --dbname="$DATABASE_URL" bmg-YYYY-MM-DD.dump
```
