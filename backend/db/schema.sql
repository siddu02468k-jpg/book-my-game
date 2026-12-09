-- Book My Game — PostgreSQL Production Schema & Migration DDL
-- Safe, idempotent creation of all core tables, foreign keys, unique constraints, indexes, and multi-instance slot exclusion.

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT DEFAULT '',
  phone_verified BOOLEAN DEFAULT FALSE,
  avatar_url TEXT DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('player', 'owner', 'admin')) DEFAULT 'player',
  auth_provider TEXT NOT NULL DEFAULT 'google',
  google_id TEXT,
  email_verified BOOLEAN DEFAULT TRUE,
  token_valid_after BIGINT,
  last_login_at TIMESTAMPTZ,
  login_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS token_valid_after BIGINT;

CREATE TABLE IF NOT EXISTS login_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT DEFAULT '',
  role TEXT NOT NULL,
  google_id TEXT,
  verified_by_google BOOLEAN NOT NULL DEFAULT FALSE,
  verified_by_phone_otp BOOLEAN NOT NULL DEFAULT FALSE,
  logged_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ip_address TEXT,
  user_agent TEXT
);

CREATE TABLE IF NOT EXISTS sports (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  icon TEXT NOT NULL,
  emoji TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS venues (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  city TEXT NOT NULL DEFAULT 'Kurnool',
  area TEXT NOT NULL,
  address TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_per_hour NUMERIC(10, 2) NOT NULL CHECK (price_per_hour > 0),
  weekend_price_per_hour NUMERIC(10, 2),
  with_lights_price_per_hour NUMERIC(10, 2),
  weekend_with_lights_price_per_hour NUMERIC(10, 2),
  open_hour SMALLINT NOT NULL CHECK (open_hour >= 0 AND open_hour <= 23),
  close_hour SMALLINT NOT NULL CHECK (close_hour >= 1 AND close_hour <= 24 AND close_hour > open_hour),
  is_indoor BOOLEAN NOT NULL DEFAULT FALSE,
  is_featured BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  amenities JSONB NOT NULL DEFAULT '[]'::jsonb,
  images JSONB NOT NULL DEFAULT '[]'::jsonb,
  sports JSONB NOT NULL DEFAULT '[]'::jsonb,
  rating NUMERIC(3, 2) NOT NULL DEFAULT 5.0,
  review_count INTEGER NOT NULL DEFAULT 0,
  cancellation_policy TEXT NOT NULL,
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  owner_full_name TEXT,
  owner_phone TEXT,
  owner_alt_phone TEXT,
  government_id_type TEXT,
  government_id_number TEXT,
  ownership_doc_proof TEXT,
  is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  verification_status TEXT NOT NULL CHECK (verification_status IN ('pending', 'under_review', 'verified', 'rejected')) DEFAULT 'pending',
  google_maps_url TEXT,
  pitch_type TEXT,
  owner_upi_id TEXT,
  bank_account_number TEXT,
  bank_ifsc TEXT,
  commission_rate NUMERIC(5, 4) NOT NULL DEFAULT 0.0500,
  unpaid_commission NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  commission_threshold NUMERIC(10, 2) NOT NULL DEFAULT 300.00,
  is_commission_blocked BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS venue_resources (
  id TEXT PRIMARY KEY,
  venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sport_slug TEXT,
  price_per_hour NUMERIC(10, 2) NOT NULL CHECK (price_per_hour > 0),
  weekend_price_per_hour NUMERIC(10, 2),
  with_lights_price_per_hour NUMERIC(10, 2),
  weekend_with_lights_price_per_hour NUMERIC(10, 2),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL CHECK (status IN ('active', 'disabled', 'maintenance')) DEFAULT 'active',
  maintenance_reason TEXT,
  maintenance_windows JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (venue_id, name)
);

ALTER TABLE venues ADD COLUMN IF NOT EXISTS with_lights_price_per_hour NUMERIC(10, 2);
ALTER TABLE venues ADD COLUMN IF NOT EXISTS weekend_with_lights_price_per_hour NUMERIC(10, 2);
ALTER TABLE venue_resources ADD COLUMN IF NOT EXISTS with_lights_price_per_hour NUMERIC(10, 2);
ALTER TABLE venue_resources ADD COLUMN IF NOT EXISTS weekend_with_lights_price_per_hour NUMERIC(10, 2);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  booking_ref TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  user_email TEXT NOT NULL,
  venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  venue_name TEXT NOT NULL DEFAULT '',
  venue_area TEXT NOT NULL DEFAULT '',
  resource_id TEXT REFERENCES venue_resources(id) ON DELETE RESTRICT,
  resource_name TEXT NOT NULL DEFAULT '',
  sport_slug TEXT NOT NULL,
  sport_name TEXT NOT NULL,
  booking_date TEXT NOT NULL,
  start_hour SMALLINT NOT NULL CHECK (start_hour >= 0 AND start_hour <= 23),
  end_hour SMALLINT NOT NULL CHECK (end_hour > start_hour AND end_hour <= 24),
  hours SMALLINT NOT NULL CHECK (hours >= 1 AND hours <= 12),
  player_name TEXT NOT NULL,
  player_phone TEXT NOT NULL,
  players_count INTEGER NOT NULL DEFAULT 2,
  with_lights BOOLEAN NOT NULL DEFAULT FALSE,
  base_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  platform_commission NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  turf_earnings NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  status TEXT NOT NULL CHECK (status IN ('pending_payment', 'confirmed', 'completed', 'cancelled', 'expired')),
  payment_status TEXT NOT NULL CHECK (payment_status IN ('unpaid', 'pending_verification', 'paid', 'failed', 'refunded')),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('pay_at_venue', 'upi', 'razorpay')),
  hold_expires_at TIMESTAMPTZ,
  utr_reference TEXT UNIQUE,
  guest_access_token_hash TEXT,
  razorpay_order_id TEXT UNIQUE,
  razorpay_order_amount_paise INTEGER,
  razorpay_currency TEXT DEFAULT 'INR',
  razorpay_payment_id TEXT UNIQUE,
  razorpay_refund_id TEXT,
  processed_refund_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  refund_status TEXT NOT NULL DEFAULT 'none',
  requested_refund_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  pending_refund_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  failed_refund_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  refund_requests JSONB NOT NULL DEFAULT '[]'::jsonb,
  refund_amount NUMERIC(10, 2),
  refunded_at TIMESTAMPTZ,
  manual_refund_confirmed_by TEXT,
  manual_refund_confirmed_at TIMESTAMPTZ,
  commission_reversed NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  requires_admin_resolution BOOLEAN NOT NULL DEFAULT FALSE,
  resolution_note TEXT,
  paid_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  notes TEXT DEFAULT '',
  venue_owner_upi_id TEXT DEFAULT '',
  commission_settled BOOLEAN NOT NULL DEFAULT FALSE,
  is_owner_blocked BOOLEAN NOT NULL DEFAULT FALSE,
  block_reason TEXT,
  owner_whatsapp_alert_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS resource_id TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS resource_name TEXT NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS with_lights BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS guest_access_token_hash TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS razorpay_order_amount_paise INTEGER;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS razorpay_currency TEXT DEFAULT 'INR';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS processed_refund_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS requested_refund_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS pending_refund_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS failed_refund_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS refund_requests JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS manual_refund_confirmed_by TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS manual_refund_confirmed_at TIMESTAMPTZ;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS requires_admin_resolution BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS resolution_note TEXT;

-- Backfill default resources for existing venues and bind legacy bookings safely without overwriting existing records
DO $$
DECLARE
  v RECORD;
  def_res_id TEXT;
BEGIN
  FOR v IN SELECT id, price_per_hour, weekend_price_per_hour, created_at FROM venues LOOP
    IF NOT EXISTS (SELECT 1 FROM venue_resources WHERE venue_id = v.id) THEN
      def_res_id := 'res_default_' || v.id;
      INSERT INTO venue_resources (
        id, venue_id, name, price_per_hour, weekend_price_per_hour,
        is_active, status, is_default, created_at, updated_at
      ) VALUES (
        def_res_id, v.id, 'Main Court / Turf', v.price_per_hour, v.weekend_price_per_hour,
        TRUE, 'active', TRUE, COALESCE(v.created_at, NOW()), NOW()
      ) ON CONFLICT (id) DO NOTHING;
    END IF;
  END LOOP;

  UPDATE bookings b
  SET
    resource_id = vr.id,
    resource_name = vr.name
  FROM (
    SELECT DISTINCT ON (venue_id) id, venue_id, name
    FROM venue_resources
    ORDER BY venue_id, is_default DESC, created_at ASC
  ) vr
  WHERE b.venue_id = vr.venue_id
    AND (b.resource_id IS NULL OR b.resource_id = '');

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'bookings_resource_id_fkey'
  ) THEN
    ALTER TABLE bookings
      ADD CONSTRAINT bookings_resource_id_fkey
      FOREIGN KEY (resource_id) REFERENCES venue_resources(id) ON DELETE RESTRICT;
  END IF;
END $$;

-- Multi-instance PostgreSQL PER-RESOURCE overlap exclusion constraint (enforced atomically by database engine)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'no_overlapping_active_slots'
  ) THEN
    ALTER TABLE bookings DROP CONSTRAINT no_overlapping_active_slots;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'no_overlapping_active_resource_slots'
  ) THEN
    ALTER TABLE bookings
      ADD CONSTRAINT no_overlapping_active_resource_slots
      EXCLUDE USING gist (
        venue_id WITH =,
        resource_id WITH =,
        booking_date WITH =,
        int4range(start_hour, end_hour, '[)') WITH &&
      ) WHERE (status IN ('pending_payment', 'confirmed', 'completed'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  rating SMALLINT NOT NULL CHECK (rating >= 1 AND rating <= 5),
  comment TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS commission_ledger (
  id TEXT PRIMARY KEY,
  venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  venue_name TEXT NOT NULL DEFAULT '',
  owner_id TEXT NOT NULL,
  booking_id TEXT REFERENCES bookings(id) ON DELETE SET NULL,
  booking_ref TEXT,
  type TEXT NOT NULL CHECK (type IN ('accrual', 'reversal', 'settlement')),
  gross_amount NUMERIC(10, 2) NOT NULL,
  turf_earnings NUMERIC(10, 2) NOT NULL,
  commission_rate NUMERIC(5, 4) NOT NULL,
  commission_amount NUMERIC(10, 2) NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('accrued', 'reversed', 'settled')),
  reference TEXT,
  actor_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS settlements (
  id TEXT PRIMARY KEY,
  venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  venue_name TEXT NOT NULL DEFAULT '',
  owner_id TEXT NOT NULL,
  amount NUMERIC(10, 2) NOT NULL CHECK (amount > 0),
  reference TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed', 'recorded')),
  settled_by TEXT NOT NULL,
  settled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (venue_id, reference)
);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL,
  admin_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  details TEXT NOT NULL,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS manual_refund_audits (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE RESTRICT,
  refund_request_id TEXT NOT NULL,
  refund_amount NUMERIC(10, 2) NOT NULL CHECK (refund_amount > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('pay_at_venue', 'upi', 'razorpay')),
  reference TEXT NOT NULL,
  confirmed_by TEXT NOT NULL,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  previous_refund_status TEXT NOT NULL,
  resulting_refund_status TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_manual_refund_audits_booking ON manual_refund_audits (booking_id, confirmed_at DESC);

CREATE TABLE IF NOT EXISTS processed_webhooks (
  event_id TEXT PRIMARY KEY,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti TEXT PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for query performance
CREATE INDEX IF NOT EXISTS idx_venues_owner_id ON venues (owner_id);
CREATE INDEX IF NOT EXISTS idx_venues_active_verified ON venues (is_active, is_verified, verification_status);
CREATE INDEX IF NOT EXISTS idx_venue_resources_venue ON venue_resources (venue_id, is_active, status);
CREATE INDEX IF NOT EXISTS idx_bookings_venue_date ON bookings (venue_id, booking_date);
CREATE INDEX IF NOT EXISTS idx_bookings_resource_date ON bookings (venue_id, resource_id, booking_date);
CREATE INDEX IF NOT EXISTS idx_bookings_user_id ON bookings (user_id);
CREATE INDEX IF NOT EXISTS idx_bookings_status_hold ON bookings (status, hold_expires_at);
CREATE INDEX IF NOT EXISTS idx_commission_ledger_venue ON commission_ledger (venue_id, owner_id);
CREATE INDEX IF NOT EXISTS idx_settlements_venue ON settlements (venue_id, owner_id);
CREATE INDEX IF NOT EXISTS idx_reviews_venue ON reviews (venue_id);
CREATE INDEX IF NOT EXISTS idx_revoked_tokens_exp ON revoked_tokens (expires_at);
