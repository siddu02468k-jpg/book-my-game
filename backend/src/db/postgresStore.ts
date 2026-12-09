import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Pool, PoolClient } from 'pg';
import {
  User,
  Sport,
  Venue,
  VenueResource,
  Booking,
  Review,
  SlotAvailability,
  LoginRecord,
  CommissionLedgerEntry,
  SettlementRecord,
  AdminAuditLog,
  ManualRefundAuditRecord,
} from '../types';
import {
  IBookMyGameStore,
  DbCounts,
  RefundTransitionDetails,
  WebhookTxContext,
  ReserveRefundInput,
  ReserveRefundResult,
  FinalizeRefundInput,
  ConfirmManualRefundInput,
  ConfirmManualRefundResult,
} from './types';
import { INITIAL_SPORTS } from './seeds';
import { monitor } from '../utils/monitoring';
import { encryptRecoveryPayload, decryptRecoveryPayload, EncryptedRecoveryEnvelope } from '../utils/backupCrypto';
import { applyConfirmManualRefund, applyFinalizeRefund, applyReserveRefund } from '../utils/refundAccounting';
import { getIstNowParts, istSlotToEpochMs, maskSensitiveIdentifier, resolveSlotHourlyRate, roundCurrency } from '../utils/validation';

function buildPgSslConfig(connectionString: string): false | { rejectUnauthorized: boolean; ca?: string } {
  const mode = (process.env.PGSSLMODE || '').trim().toLowerCase();
  const isLocal = connectionString.includes('localhost') || connectionString.includes('127.0.0.1');

  if (mode === 'disable' || (isLocal && mode !== 'require' && mode !== 'verify-full' && mode !== 'verify-ca')) {
    return false;
  }

  const allowSelfSigned = mode === 'no-verify' || process.env.DATABASE_SSL_ALLOW_SELF_SIGNED === 'true';
  const rawCa = (process.env.DATABASE_CA_CERT || '').trim();
  let ca: string | undefined;
  if (rawCa) {
    ca = rawCa.includes('BEGIN CERTIFICATE')
      ? rawCa.replace(/\\n/g, '\n')
      : fs.existsSync(rawCa)
        ? fs.readFileSync(rawCa, 'utf-8')
        : undefined;
  }

  return {
    rejectUnauthorized: !allowSelfSigned,
    ...(ca ? { ca } : {}),
  };
}

function buildSlotAvailabilityList(
  venue: Venue,
  date: string,
  dayBookings: Booking[],
  resource?: VenueResource,
  withLights: boolean = false
): SlotAvailability[] {
  const withoutLightsPrice = resolveSlotHourlyRate({ venue, resource, date, withLights: false }).hourlyRate;
  const withLightsPrice = resolveSlotHourlyRate({ venue, resource, date, withLights: true }).hourlyRate;
  const price = withLights ? withLightsPrice : withoutLightsPrice;

  const istNow = getIstNowParts();
  const isToday = date === istNow.dateStr;
  const isPastDate = date < istNow.dateStr;
  const isResourceDisabled = Boolean(resource && (!resource.isActive || resource.status === 'disabled'));
  const isWholeMaintenance = Boolean(resource && resource.status === 'maintenance');
  const windows = (resource?.maintenanceWindows || []).filter((w) => w.date === date);

  const slots: SlotAvailability[] = [];
  for (let h = venue.openHour; h < venue.closeHour; h++) {
    const matching = dayBookings.find((b) => h >= b.startHour && h < b.endHour);
    const isWindowMaintenance = windows.some((w) => h >= w.startHour && h < w.endHour);
    const isMaintenance = isWholeMaintenance || isWindowMaintenance;
    const isBooked = Boolean(matching);
    const isPendingHold = Boolean(matching && matching.status === 'pending_payment');
    const isPast = isPastDate || (isToday && h <= istNow.hour);

    const startFmt = h === 0 ? '12:00 AM' : h < 12 ? `${h}:00 AM` : `${h === 12 ? 12 : h - 12}:00 PM`;
    const endH = h + 1;
    const endFmt = endH === 24 ? '12:00 AM' : endH < 12 ? `${endH}:00 AM` : `${endH === 12 ? 12 : endH - 12}:00 PM`;

    slots.push({
      hour: h,
      timeString: `${startFmt} - ${endFmt}`,
      price,
      withoutLightsPrice,
      withLightsPrice,
      isBooked,
      isPast,
      isPendingHold,
      isMaintenance,
      isDisabled: isResourceDisabled,
      resourceId: resource?.id,
    });
  }
  return slots;
}

function mapResource(r: any): VenueResource {
  const status = (r.status || (r.is_active !== false ? 'active' : 'disabled')) as VenueResource['status'];
  return {
    id: r.id,
    venueId: r.venue_id,
    name: r.name,
    sportSlug: r.sport_slug || undefined,
    pricePerHour: Number(r.price_per_hour),
    weekendPricePerHour:
      r.weekend_price_per_hour !== null && r.weekend_price_per_hour !== undefined
        ? Number(r.weekend_price_per_hour)
        : undefined,
    withLightsPricePerHour:
      r.with_lights_price_per_hour !== null && r.with_lights_price_per_hour !== undefined
        ? Number(r.with_lights_price_per_hour)
        : undefined,
    weekendWithLightsPricePerHour:
      r.weekend_with_lights_price_per_hour !== null && r.weekend_with_lights_price_per_hour !== undefined
        ? Number(r.weekend_with_lights_price_per_hour)
        : undefined,
    isActive: r.is_active !== false && status === 'active',
    status,
    maintenanceReason: r.maintenance_reason || undefined,
    maintenanceWindows: Array.isArray(r.maintenance_windows) ? r.maintenance_windows : [],
    isDefault: Boolean(r.is_default),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : undefined,
  };
}

function mapUser(r: any): User {
  return {
    id: r.id,
    name: r.name,
    email: r.email,
    phone: r.phone || '',
    phoneVerified: Boolean(r.phone_verified),
    avatarUrl: r.avatar_url || '',
    role: r.role,
    authProvider: (r.auth_provider || 'google') as 'google',
    googleId: r.google_id || undefined,
    emailVerified: r.email_verified !== false,
    tokenValidAfter: r.token_valid_after !== null && r.token_valid_after !== undefined ? Number(r.token_valid_after) : undefined,
    lastLoginAt: r.last_login_at ? new Date(r.last_login_at).toISOString() : undefined,
    loginCount: Number(r.login_count || 0),
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function mapLoginLog(r: any): LoginRecord {
  return {
    id: r.id,
    userId: r.user_id,
    email: r.email,
    phone: r.phone || '',
    role: r.role,
    googleId: r.google_id || undefined,
    verifiedByGoogle: Boolean(r.verified_by_google),
    verifiedByPhoneOtp: Boolean(r.verified_by_phone_otp),
    loggedInAt: new Date(r.logged_in_at).toISOString(),
    ipAddress: r.ip_address || undefined,
    userAgent: r.user_agent || undefined,
  };
}

function mapSport(r: any): Sport {
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    icon: r.icon,
    emoji: r.emoji,
    isActive: r.is_active !== false,
  };
}

function mapVenue(r: any): Venue {
  return {
    id: r.id,
    ownerId: r.owner_id,
    name: r.name,
    slug: r.slug,
    city: r.city || 'Kurnool',
    area: r.area,
    address: r.address,
    description: r.description || '',
    pricePerHour: Number(r.price_per_hour),
    weekendPricePerHour: r.weekend_price_per_hour !== null && r.weekend_price_per_hour !== undefined ? Number(r.weekend_price_per_hour) : undefined,
    withLightsPricePerHour: r.with_lights_price_per_hour !== null && r.with_lights_price_per_hour !== undefined ? Number(r.with_lights_price_per_hour) : undefined,
    weekendWithLightsPricePerHour: r.weekend_with_lights_price_per_hour !== null && r.weekend_with_lights_price_per_hour !== undefined ? Number(r.weekend_with_lights_price_per_hour) : undefined,
    openHour: Number(r.open_hour),
    closeHour: Number(r.close_hour),
    isIndoor: Boolean(r.is_indoor),
    isFeatured: Boolean(r.is_featured),
    isActive: Boolean(r.is_active),
    amenities: Array.isArray(r.amenities) ? r.amenities : [],
    images: Array.isArray(r.images) ? r.images : [],
    sports: Array.isArray(r.sports) ? r.sports : [],
    rating: Number(r.rating || 5),
    reviewCount: Number(r.review_count || 0),
    cancellationPolicy: r.cancellation_policy,
    lat: r.lat !== null && r.lat !== undefined ? Number(r.lat) : undefined,
    lng: r.lng !== null && r.lng !== undefined ? Number(r.lng) : undefined,
    ownerFullName: r.owner_full_name || undefined,
    ownerPhone: r.owner_phone || undefined,
    ownerAltPhone: r.owner_alt_phone || undefined,
    governmentIdType: r.government_id_type || undefined,
    governmentIdNumber: r.government_id_number || undefined,
    ownershipDocProof: r.ownership_doc_proof || undefined,
    isVerified: Boolean(r.is_verified),
    verificationStatus: r.verification_status,
    googleMapsUrl: r.google_maps_url || undefined,
    pitchType: r.pitch_type || undefined,
    ownerUpiId: r.owner_upi_id || undefined,
    bankAccountNumber: r.bank_account_number || undefined,
    bankIfsc: r.bank_ifsc || undefined,
    commissionRate: Number(r.commission_rate || 0.05),
    unpaidCommission: Number(r.unpaid_commission || 0),
    commissionThreshold: Number(r.commission_threshold || 300),
    isCommissionBlocked: Boolean(r.is_commission_blocked),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : undefined,
  };
}

function mapBooking(r: any): Booking {
  return {
    id: r.id,
    bookingRef: r.booking_ref,
    userId: r.user_id,
    userEmail: r.user_email,
    venueId: r.venue_id,
    venueName: r.venue_name || '',
    venueArea: r.venue_area || '',
    resourceId: r.resource_id || `res_default_${r.venue_id}`,
    resourceName: r.resource_name || undefined,
    sportSlug: r.sport_slug,
    sportName: r.sport_name,
    date: r.booking_date,
    startHour: Number(r.start_hour),
    endHour: Number(r.end_hour),
    hours: Number(r.hours),
    playerName: r.player_name,
    playerPhone: r.player_phone,
    playersCount: Number(r.players_count || 2),
    withLights: Boolean(r.with_lights),
    baseAmount: Number(r.base_amount || 0),
    platformCommission: Number(r.platform_commission || 0),
    amount: Number(r.amount || 0),
    turfEarnings: Number(r.turf_earnings || 0),
    status: r.status,
    paymentStatus: r.payment_status,
    paymentMethod: r.payment_method,
    holdExpiresAt: r.hold_expires_at ? new Date(r.hold_expires_at).toISOString() : undefined,
    utrReference: r.utr_reference || undefined,
    guestAccessTokenHash: r.guest_access_token_hash || undefined,
    razorpayOrderId: r.razorpay_order_id || undefined,
    razorpayOrderAmountPaise:
      r.razorpay_order_amount_paise !== null && r.razorpay_order_amount_paise !== undefined
        ? Number(r.razorpay_order_amount_paise)
        : undefined,
    razorpayCurrency: r.razorpay_currency || 'INR',
    razorpayPaymentId: r.razorpay_payment_id || undefined,
    razorpayRefundId: r.razorpay_refund_id || undefined,
    processedRefundIds: Array.isArray(r.processed_refund_ids) ? r.processed_refund_ids : [],
    refundStatus: r.refund_status || 'none',
    requestedRefundAmount: Number(r.requested_refund_amount || 0),
    pendingRefundAmount: Number(r.pending_refund_amount || 0),
    failedRefundAmount: Number(r.failed_refund_amount || 0),
    refundRequests: Array.isArray(r.refund_requests) ? r.refund_requests : [],
    refundAmount: r.refund_amount !== null && r.refund_amount !== undefined ? Number(r.refund_amount) : undefined,
    refundedAt: r.refunded_at ? new Date(r.refunded_at).toISOString() : undefined,
    manualRefundConfirmedBy: r.manual_refund_confirmed_by || undefined,
    manualRefundConfirmedAt: r.manual_refund_confirmed_at ? new Date(r.manual_refund_confirmed_at).toISOString() : undefined,
    commissionReversed: Number(r.commission_reversed || 0),
    requiresAdminResolution: Boolean(r.requires_admin_resolution),
    resolutionNote: r.resolution_note || undefined,
    paidAt: r.paid_at ? new Date(r.paid_at).toISOString() : undefined,
    cancelledAt: r.cancelled_at ? new Date(r.cancelled_at).toISOString() : undefined,
    notes: r.notes || undefined,
    venueOwnerUpiId: r.venue_owner_upi_id || undefined,
    commissionSettled: Boolean(r.commission_settled),
    isOwnerBlocked: Boolean(r.is_owner_blocked),
    blockReason: r.block_reason || undefined,
    ownerWhatsAppAlertUrl: r.owner_whatsapp_alert_url || undefined,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function mapLedger(r: any): CommissionLedgerEntry {
  return {
    id: r.id,
    venueId: r.venue_id,
    venueName: r.venue_name || '',
    ownerId: r.owner_id,
    bookingId: r.booking_id || undefined,
    bookingRef: r.booking_ref || undefined,
    type: r.type,
    grossAmount: Number(r.gross_amount),
    turfEarnings: Number(r.turf_earnings),
    commissionRate: Number(r.commission_rate),
    commissionAmount: Number(r.commission_amount),
    status: r.status,
    reference: r.reference || undefined,
    actorId: r.actor_id || undefined,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function mapSettlement(r: any): SettlementRecord {
  return {
    id: r.id,
    venueId: r.venue_id,
    venueName: r.venue_name || '',
    ownerId: r.owner_id,
    amount: Number(r.amount),
    reference: r.reference,
    status: r.status,
    settledBy: r.settled_by,
    settledAt: new Date(r.settled_at).toISOString(),
  };
}

function mapReview(r: any): Review {
  return {
    id: r.id,
    venueId: r.venue_id,
    userId: r.user_id,
    authorName: r.author_name,
    rating: Number(r.rating),
    comment: r.comment,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function mapAuditLog(r: any): AdminAuditLog {
  return {
    id: r.id,
    adminId: r.admin_id,
    adminEmail: r.admin_email,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    details: r.details,
    ipAddress: r.ip_address || undefined,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function mapManualRefundAudit(r: any): ManualRefundAuditRecord {
  return {
    id: r.id,
    bookingId: r.booking_id,
    refundRequestId: r.refund_request_id,
    refundAmount: Number(r.refund_amount),
    paymentMethod: r.payment_method,
    reference: r.reference,
    confirmedBy: r.confirmed_by,
    confirmedAt: new Date(r.confirmed_at).toISOString(),
    previousRefundStatus: r.previous_refund_status,
    resultingRefundStatus: r.resulting_refund_status,
  };
}

export class PostgresStore implements IBookMyGameStore {
  public readonly backendType = 'postgres' as const;
  private pool: Pool;
  private sweeperTimer: NodeJS.Timeout | null = null;
  private initialized = false;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: Number(process.env.PG_POOL_MAX || 10),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
      ssl: buildPgSslConfig(connectionString),
    });
  }

  public async init(): Promise<void> {
    if (this.initialized) return;

    const schemaPath = path.resolve(__dirname, '..', '..', 'db', 'schema.sql');
    const schemaSql = fs.readFileSync(schemaPath, 'utf-8');

    const client = await this.pool.connect();
    try {
      await client.query(schemaSql);
      await client.query(
        `INSERT INTO schema_migrations (version) VALUES ($1), ($2), ($3) ON CONFLICT (version) DO NOTHING`,
        ['2026_12_08_initial_postgres_schema', '2026_12_08_multi_resource_bookings', '2026_12_09_lights_pricing']
      );

      for (const sp of INITIAL_SPORTS) {
        await client.query(
          `INSERT INTO sports (id, name, slug, icon, emoji, is_active)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name`,
          [sp.id, sp.name, sp.slug, sp.icon, sp.emoji, sp.isActive]
        );
      }

      await this.expireStaleHoldsWithClient(client);
    } finally {
      client.release();
    }

    this.sweeperTimer = setInterval(() => {
      this.expireStaleHolds().catch((err) => console.error('PG sweeper error:', err));
      this.pool
        .query(`DELETE FROM revoked_tokens WHERE expires_at < NOW()`)
        .catch(() => undefined);
    }, 60 * 1000);
    this.sweeperTimer.unref();
    this.initialized = true;
  }

  public async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  public async close(): Promise<void> {
    if (this.sweeperTimer) {
      clearInterval(this.sweeperTimer);
      this.sweeperTimer = null;
    }
    await this.pool.end();
  }

  public async getCounts(): Promise<DbCounts> {
    const res = await this.pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM venues) AS venues,
        (SELECT COUNT(*)::int FROM venue_resources) AS resources,
        (SELECT COUNT(*)::int FROM bookings) AS bookings,
        (SELECT COUNT(*)::int FROM users) AS users,
        (SELECT COUNT(*)::int FROM sports) AS sports
    `);
    const row = res.rows[0] || {};
    return {
      venues: Number(row.venues || 0),
      resources: Number(row.resources || 0),
      bookings: Number(row.bookings || 0),
      users: Number(row.users || 0),
      sports: Number(row.sports || 0),
      backendType: 'postgres',
    };
  }

  private async withTx<T>(fn: (client: PoolClient) => Promise<T>, serializable = false): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query(serializable ? 'BEGIN ISOLATION LEVEL SERIALIZABLE' : 'BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async expireStaleHoldsWithClient(client: PoolClient): Promise<number> {
    const res = await client.query(`
      UPDATE bookings
      SET
        status = 'expired',
        payment_status = CASE WHEN payment_status = 'unpaid' THEN 'failed' ELSE payment_status END
      WHERE status = 'pending_payment'
        AND hold_expires_at IS NOT NULL
        AND hold_expires_at < NOW()
    `);
    return res.rowCount || 0;
  }

  // =========================================================
  // AUTH / REVOCATION & USERS
  // =========================================================
  public async revokeToken(jti: string, expiresAtMs: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO revoked_tokens (jti, expires_at)
       VALUES ($1, $2)
       ON CONFLICT (jti) DO UPDATE SET expires_at = EXCLUDED.expires_at`,
      [jti, new Date(expiresAtMs)]
    );
  }

  public async isTokenRevoked(jti: string): Promise<boolean> {
    const res = await this.pool.query(
      `SELECT 1 FROM revoked_tokens WHERE jti = $1 AND expires_at >= NOW() LIMIT 1`,
      [jti]
    );
    return (res.rowCount || 0) > 0;
  }

  public async findUserByEmail(email: string): Promise<User | undefined> {
    const res = await this.pool.query(
      `SELECT * FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
      [email.trim()]
    );
    return res.rows[0] ? mapUser(res.rows[0]) : undefined;
  }

  public async findUserById(id: string): Promise<User | undefined> {
    const res = await this.pool.query(`SELECT * FROM users WHERE id = $1 LIMIT 1`, [id]);
    return res.rows[0] ? mapUser(res.rows[0]) : undefined;
  }

  public async createUser(user: User): Promise<User> {
    const res = await this.pool.query(
      `INSERT INTO users (id, name, email, phone, phone_verified, avatar_url, role, auth_provider, google_id, email_verified, token_valid_after, last_login_at, login_count, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING *`,
      [
        user.id,
        user.name,
        user.email.trim().toLowerCase(),
        user.phone || '',
        Boolean(user.phoneVerified),
        user.avatarUrl || '',
        user.role,
        user.authProvider || 'google',
        user.googleId || null,
        user.emailVerified !== false,
        user.tokenValidAfter ?? null,
        user.lastLoginAt || null,
        user.loginCount || 0,
        user.createdAt || new Date().toISOString(),
      ]
    );
    return mapUser(res.rows[0]);
  }

  public async updateUser(user: User): Promise<User> {
    const res = await this.pool.query(
      `UPDATE users
       SET name=$2, phone=$3, phone_verified=$4, avatar_url=$5, role=$6, auth_provider=$7, google_id=$8,
           email_verified=$9, token_valid_after=COALESCE($10, token_valid_after), last_login_at=$11, login_count=$12
       WHERE id=$1 OR LOWER(email)=LOWER($13)
       RETURNING *`,
      [
        user.id,
        user.name,
        user.phone || '',
        Boolean(user.phoneVerified),
        user.avatarUrl || '',
        user.role,
        user.authProvider || 'google',
        user.googleId || null,
        user.emailVerified !== false,
        user.tokenValidAfter ?? null,
        user.lastLoginAt || null,
        user.loginCount || 0,
        user.email.trim().toLowerCase(),
      ]
    );
    return res.rows[0] ? mapUser(res.rows[0]) : this.createUser(user);
  }

  public async updateUserRole(
    userId: string,
    role: 'player' | 'owner' | 'admin',
    revokePriorTokens: boolean = true
  ): Promise<User | null> {
    const validAfter = revokePriorTokens ? Math.floor(Date.now() / 1000) * 1000 : null;
    const res = await this.pool.query(
      `UPDATE users SET role = $2, token_valid_after = COALESCE($3, token_valid_after) WHERE id = $1 RETURNING *`,
      [userId, role, validAfter]
    );
    return res.rows[0] ? mapUser(res.rows[0]) : null;
  }

  public async recordLoginEvent(record: LoginRecord): Promise<LoginRecord> {
    const res = await this.pool.query(
      `INSERT INTO login_logs (id, user_id, email, phone, role, google_id, verified_by_google, verified_by_phone_otp, logged_in_at, ip_address, user_agent)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING *`,
      [
        record.id,
        record.userId,
        record.email,
        record.phone || '',
        record.role,
        record.googleId || null,
        Boolean(record.verifiedByGoogle),
        Boolean(record.verifiedByPhoneOtp),
        record.loggedInAt,
        record.ipAddress || null,
        record.userAgent || null,
      ]
    );
    return mapLoginLog(res.rows[0]);
  }

  public async getUserLoginHistory(userId: string): Promise<LoginRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM login_logs WHERE user_id = $1 ORDER BY logged_in_at DESC`,
      [userId]
    );
    return res.rows.map(mapLoginLog);
  }

  public async getAllUsers(): Promise<User[]> {
    const res = await this.pool.query(`SELECT * FROM users ORDER BY created_at DESC`);
    return res.rows.map(mapUser);
  }

  public async getAllLoginLogsForAdmin(limit: number = 100): Promise<LoginRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM login_logs ORDER BY logged_in_at DESC LIMIT $1`,
      [limit]
    );
    return res.rows.map(mapLoginLog);
  }

  // =========================================================
  // SPORTS
  // =========================================================
  public async getSports(): Promise<Sport[]> {
    const res = await this.pool.query(`SELECT * FROM sports WHERE is_active = TRUE ORDER BY id ASC`);
    return res.rows.map(mapSport);
  }

  public async getAllSportsForAdmin(): Promise<Sport[]> {
    const res = await this.pool.query(`SELECT * FROM sports ORDER BY id ASC`);
    return res.rows.map(mapSport);
  }

  public async toggleSportActive(sportId: string): Promise<Sport | null> {
    const res = await this.pool.query(
      `UPDATE sports SET is_active = NOT is_active WHERE id = $1 RETURNING *`,
      [sportId]
    );
    return res.rows[0] ? mapSport(res.rows[0]) : null;
  }

  // =========================================================
  // VENUES & MULTI-RESOURCE MANAGEMENT
  // =========================================================
  private async attachResourcesToVenues(venues: Venue[], client?: PoolClient): Promise<Venue[]> {
    if (venues.length === 0) return venues;
    const venueIds = venues.map((v) => v.id);
    const runner = client || this.pool;
    const res = await runner.query(
      `SELECT * FROM venue_resources WHERE venue_id = ANY($1::text[]) ORDER BY is_default DESC, name ASC`,
      [venueIds]
    );
    const grouped = new Map<string, VenueResource[]>();
    for (const row of res.rows) {
      const mapped = mapResource(row);
      const list = grouped.get(mapped.venueId) || [];
      list.push(mapped);
      grouped.set(mapped.venueId, list);
    }
    return venues.map((v) => ({
      ...v,
      resources: grouped.get(v.id) || [],
    }));
  }

  private async upsertResourceWithClient(client: PoolClient, resource: VenueResource): Promise<VenueResource> {
    const status = resource.status || (resource.isActive !== false ? 'active' : 'disabled');
    const res = await client.query(
      `INSERT INTO venue_resources (
        id, venue_id, name, sport_slug, price_per_hour, weekend_price_per_hour,
        with_lights_price_per_hour, weekend_with_lights_price_per_hour,
        is_active, status, maintenance_reason, maintenance_windows, is_default, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14)
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        sport_slug = EXCLUDED.sport_slug,
        price_per_hour = EXCLUDED.price_per_hour,
        weekend_price_per_hour = EXCLUDED.weekend_price_per_hour,
        with_lights_price_per_hour = EXCLUDED.with_lights_price_per_hour,
        weekend_with_lights_price_per_hour = EXCLUDED.weekend_with_lights_price_per_hour,
        is_active = EXCLUDED.is_active,
        status = EXCLUDED.status,
        maintenance_reason = EXCLUDED.maintenance_reason,
        maintenance_windows = EXCLUDED.maintenance_windows,
        updated_at = NOW()
      RETURNING *`,
      [
        resource.id,
        resource.venueId,
        resource.name,
        resource.sportSlug || null,
        resource.pricePerHour,
        resource.weekendPricePerHour ?? null,
        resource.withLightsPricePerHour ?? null,
        resource.weekendWithLightsPricePerHour ?? null,
        status === 'active',
        status,
        resource.maintenanceReason || null,
        JSON.stringify(resource.maintenanceWindows || []),
        Boolean(resource.isDefault),
        resource.createdAt || new Date().toISOString(),
      ]
    );
    return mapResource(res.rows[0]);
  }

  public async getVenues(filter?: { sport?: string; area?: string; search?: string; sort?: string }): Promise<Venue[]> {
    const res = await this.pool.query(
      `SELECT * FROM venues
       WHERE is_active = TRUE
         AND is_verified = TRUE
         AND verification_status = 'verified'
         AND is_commission_blocked = FALSE`
    );
    let result = await this.attachResourcesToVenues(res.rows.map(mapVenue));

    if (filter?.sport && filter.sport !== 'all') {
      const target = filter.sport.toLowerCase();
      result = result.filter((v) => v.sports.includes(target));
    }
    if (filter?.area && filter.area !== 'all') {
      const target = filter.area.toLowerCase();
      result = result.filter((v) => v.area.toLowerCase() === target);
    }
    if (filter?.search) {
      const q = filter.search.toLowerCase();
      result = result.filter(
        (v) =>
          v.name.toLowerCase().includes(q) ||
          v.area.toLowerCase().includes(q) ||
          v.description.toLowerCase().includes(q)
      );
    }

    if (filter?.sort === 'price_asc') {
      result.sort((a, b) => a.pricePerHour - b.pricePerHour);
    } else if (filter?.sort === 'price_desc') {
      result.sort((a, b) => b.pricePerHour - a.pricePerHour);
    } else {
      result.sort((a, b) => b.rating - a.rating);
    }
    return result;
  }

  public async getVenueBySlug(slug: string): Promise<Venue | undefined> {
    const res = await this.pool.query(
      `SELECT * FROM venues
       WHERE slug = $1 AND is_active = TRUE AND is_verified = TRUE AND verification_status = 'verified'
       LIMIT 1`,
      [slug]
    );
    if (!res.rows[0]) return undefined;
    const [venue] = await this.attachResourcesToVenues([mapVenue(res.rows[0])]);
    return venue;
  }

  public async getVenueById(id: string): Promise<Venue | undefined> {
    const res = await this.pool.query(`SELECT * FROM venues WHERE id = $1 LIMIT 1`, [id]);
    if (!res.rows[0]) return undefined;
    const [venue] = await this.attachResourcesToVenues([mapVenue(res.rows[0])]);
    return venue;
  }

  public async getOwnerVenues(ownerId: string): Promise<Venue[]> {
    const res = await this.pool.query(
      `SELECT * FROM venues WHERE owner_id = $1 ORDER BY created_at DESC`,
      [ownerId]
    );
    return this.attachResourcesToVenues(res.rows.map(mapVenue));
  }

  public async getAllVenuesForAdmin(): Promise<Venue[]> {
    const res = await this.pool.query(`SELECT * FROM venues ORDER BY created_at DESC`);
    return this.attachResourcesToVenues(res.rows.map(mapVenue));
  }

  public async setVenueVerification(
    venueId: string,
    status: 'verified' | 'under_review' | 'rejected'
  ): Promise<Venue | null> {
    const res = await this.pool.query(
      `UPDATE venues
       SET verification_status = $2,
           is_verified = ($2 = 'verified'),
           is_active = CASE
             WHEN $2 = 'verified' AND is_commission_blocked = FALSE THEN TRUE
             WHEN $2 = 'rejected' THEN FALSE
             ELSE is_active
           END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [venueId, status]
    );
    return res.rows[0] ? mapVenue(res.rows[0]) : null;
  }

  public async createVenue(venue: Venue): Promise<Venue> {
    return this.withTx(async (client) => {
      const res = await client.query(
        `INSERT INTO venues (
          id, owner_id, name, slug, city, area, address, description,
          price_per_hour, weekend_price_per_hour, with_lights_price_per_hour, weekend_with_lights_price_per_hour,
          open_hour, close_hour,
          is_indoor, is_featured, is_active, amenities, images, sports,
          rating, review_count, cancellation_policy, lat, lng,
          owner_full_name, owner_phone, owner_alt_phone, government_id_type,
          government_id_number, ownership_doc_proof, is_verified, verification_status,
          google_maps_url, pitch_type, owner_upi_id, bank_account_number, bank_ifsc,
          commission_rate, unpaid_commission, commission_threshold, is_commission_blocked, created_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19::jsonb,$20::jsonb,
          $21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43
        ) RETURNING *`,
        [
          venue.id,
          venue.ownerId,
          venue.name,
          venue.slug,
          venue.city || 'Kurnool',
          venue.area,
          venue.address,
          venue.description,
          venue.pricePerHour,
          venue.weekendPricePerHour ?? null,
          venue.withLightsPricePerHour ?? null,
          venue.weekendWithLightsPricePerHour ?? null,
          venue.openHour,
          venue.closeHour,
          Boolean(venue.isIndoor),
          Boolean(venue.isFeatured),
          Boolean(venue.isActive),
          JSON.stringify(venue.amenities || []),
          JSON.stringify(venue.images || []),
          JSON.stringify(venue.sports || []),
          venue.rating ?? 5,
          venue.reviewCount ?? 0,
          venue.cancellationPolicy,
          venue.lat ?? null,
          venue.lng ?? null,
          venue.ownerFullName || null,
          venue.ownerPhone || null,
          venue.ownerAltPhone || null,
          venue.governmentIdType || null,
          venue.governmentIdNumber || null,
          venue.ownershipDocProof || null,
          Boolean(venue.isVerified),
          venue.verificationStatus || 'pending',
          venue.googleMapsUrl || null,
          venue.pitchType || null,
          venue.ownerUpiId || null,
          venue.bankAccountNumber || null,
          venue.bankIfsc || null,
          venue.commissionRate ?? 0.05,
          venue.unpaidCommission ?? 0,
          venue.commissionThreshold ?? 300,
          Boolean(venue.isCommissionBlocked),
          venue.createdAt || new Date().toISOString(),
        ]
      );
      const createdVenue = mapVenue(res.rows[0]);
      const insertedResources: VenueResource[] = [];
      if (Array.isArray(venue.resources) && venue.resources.length > 0) {
        for (const r of venue.resources) {
          insertedResources.push(await this.upsertResourceWithClient(client, { ...r, venueId: createdVenue.id }));
        }
      } else {
        insertedResources.push(
          await this.upsertResourceWithClient(client, {
            id: `res_default_${createdVenue.id}`,
            venueId: createdVenue.id,
            name: 'Main Court / Turf',
            sportSlug: createdVenue.sports?.length === 1 ? createdVenue.sports[0] : undefined,
            pricePerHour: createdVenue.pricePerHour,
            weekendPricePerHour: createdVenue.weekendPricePerHour,
            withLightsPricePerHour: createdVenue.withLightsPricePerHour,
            weekendWithLightsPricePerHour: createdVenue.weekendWithLightsPricePerHour,
            isActive: true,
            status: 'active',
            maintenanceWindows: [],
            isDefault: true,
            createdAt: createdVenue.createdAt,
          })
        );
      }
      return { ...createdVenue, resources: insertedResources };
    });
  }

  public async updateVenue(
    venueId: string,
    ownerId: string,
    isAdmin: boolean,
    updates: Partial<Venue>
  ): Promise<Venue | null> {
    const current = await this.getVenueById(venueId);
    if (!current || (current.ownerId !== ownerId && !isAdmin)) return null;

    const merged: Venue = { ...current, ...updates };
    const res = await this.pool.query(
      `UPDATE venues SET
        name=$2, area=$3, address=$4, description=$5, pitch_type=$6,
        google_maps_url=$7, is_indoor=$8, price_per_hour=$9, weekend_price_per_hour=$10,
        with_lights_price_per_hour=$11, weekend_with_lights_price_per_hour=$12,
        open_hour=$13, close_hour=$14, amenities=$15::jsonb, sports=$16::jsonb,
        images=$17::jsonb, owner_upi_id=$18, updated_at=NOW()
       WHERE id=$1
       RETURNING *`,
      [
        venueId,
        merged.name,
        merged.area,
        merged.address,
        merged.description,
        merged.pitchType || null,
        merged.googleMapsUrl || null,
        Boolean(merged.isIndoor),
        merged.pricePerHour,
        merged.weekendPricePerHour ?? null,
        merged.withLightsPricePerHour ?? null,
        merged.weekendWithLightsPricePerHour ?? null,
        merged.openHour,
        merged.closeHour,
        JSON.stringify(merged.amenities || []),
        JSON.stringify(merged.sports || []),
        JSON.stringify(merged.images || []),
        merged.ownerUpiId || null,
      ]
    );
    if (!res.rows[0]) return null;
    const [hydrated] = await this.attachResourcesToVenues([mapVenue(res.rows[0])]);
    return hydrated;
  }

  public async toggleVenueActive(venueId: string, ownerId: string, isAdmin: boolean = false): Promise<Venue | null> {
    const venue = await this.getVenueById(venueId);
    if (!venue || (venue.ownerId !== ownerId && !isAdmin)) return null;
    if (!venue.isActive && (venue.isCommissionBlocked || venue.verificationStatus !== 'verified') && !isAdmin) {
      return null;
    }
    const res = await this.pool.query(
      `UPDATE venues SET is_active = NOT is_active, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [venueId]
    );
    return res.rows[0] ? mapVenue(res.rows[0]) : null;
  }

  public async toggleVenueActiveByAdmin(venueId: string): Promise<Venue | null> {
    const res = await this.pool.query(
      `UPDATE venues SET is_active = NOT is_active, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [venueId]
    );
    return res.rows[0] ? mapVenue(res.rows[0]) : null;
  }

  public async toggleVenueFeaturedByAdmin(venueId: string): Promise<Venue | null> {
    const res = await this.pool.query(
      `UPDATE venues SET is_featured = NOT is_featured, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [venueId]
    );
    return res.rows[0] ? mapVenue(res.rows[0]) : null;
  }

  public async deleteVenueByAdmin(venueId: string): Promise<boolean> {
    const res = await this.pool.query(`DELETE FROM venues WHERE id = $1`, [venueId]);
    return (res.rowCount || 0) > 0;
  }

  public async deleteVenueByOwner(venueId: string, ownerId: string): Promise<{ ok: boolean; error?: string }> {
    return this.withTx(async (client) => {
      const vRes = await client.query(`SELECT * FROM venues WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [
        venueId,
        ownerId,
      ]);
      if ((vRes.rowCount || 0) === 0) {
        return { ok: false, error: 'Venue not found or unauthorized.' };
      }
      const activeRes = await client.query(
        `SELECT 1 FROM bookings WHERE venue_id = $1 AND status IN ('confirmed', 'pending_payment') LIMIT 1`,
        [venueId]
      );
      if ((activeRes.rowCount || 0) > 0) {
        return {
          ok: false,
          error: 'Cannot delete a facility with active upcoming bookings. Pause or resolve bookings first.',
        };
      }
      await client.query(`DELETE FROM venues WHERE id = $1`, [venueId]);
      return { ok: true };
    });
  }

  public async updateVenueUpi(venueId: string, ownerId: string, upiId: string, isAdmin: boolean = false): Promise<Venue | null> {
    const venue = await this.getVenueById(venueId);
    if (!venue || (venue.ownerId !== ownerId && !isAdmin)) return null;
    const res = await this.pool.query(
      `UPDATE venues SET owner_upi_id = $2, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [venueId, upiId.trim()]
    );
    if (!res.rows[0]) return null;
    const [hydrated] = await this.attachResourcesToVenues([mapVenue(res.rows[0])]);
    return hydrated;
  }

  // =========================================================
  // VENUE RESOURCES (COURTS / NETS / TURFS)
  // =========================================================
  public async getVenueResources(venueId: string, includeUnavailable: boolean = true): Promise<VenueResource[]> {
    const res = await this.pool.query(
      `SELECT * FROM venue_resources WHERE venue_id = $1 ORDER BY is_default DESC, name ASC`,
      [venueId]
    );
    const list = res.rows.map(mapResource);
    return includeUnavailable ? list : list.filter((r) => r.isActive && r.status === 'active');
  }

  public async getResourceById(resourceId: string): Promise<VenueResource | undefined> {
    const res = await this.pool.query(`SELECT * FROM venue_resources WHERE id = $1 LIMIT 1`, [resourceId]);
    return res.rows[0] ? mapResource(res.rows[0]) : undefined;
  }

  public async createVenueResource(resource: VenueResource): Promise<VenueResource> {
    return this.withTx((client) => this.upsertResourceWithClient(client, resource));
  }

  public async updateVenueResource(
    resourceId: string,
    venueId: string,
    updates: Partial<VenueResource>
  ): Promise<VenueResource | null> {
    return this.withTx(async (client) => {
      const currentRes = await client.query(
        `SELECT * FROM venue_resources WHERE id = $1 AND venue_id = $2 FOR UPDATE`,
        [resourceId, venueId]
      );
      if ((currentRes.rowCount || 0) === 0) return null;
      const current = mapResource(currentRes.rows[0]);
      const nextStatus =
        updates.status !== undefined
          ? updates.status
          : updates.isActive !== undefined
            ? updates.isActive
              ? 'active'
              : current.status === 'maintenance'
                ? 'maintenance'
                : 'disabled'
            : current.status;
      const merged: VenueResource = {
        ...current,
        ...updates,
        id: current.id,
        venueId: current.venueId,
        status: nextStatus,
        isActive: nextStatus === 'active',
        maintenanceWindows: Array.isArray(updates.maintenanceWindows)
          ? updates.maintenanceWindows
          : current.maintenanceWindows || [],
      };
      const updated = await client.query(
        `UPDATE venue_resources SET
          name = $3,
          sport_slug = $4,
          price_per_hour = $5,
          weekend_price_per_hour = $6,
          with_lights_price_per_hour = $7,
          weekend_with_lights_price_per_hour = $8,
          is_active = $9,
          status = $10,
          maintenance_reason = $11,
          maintenance_windows = $12::jsonb,
          updated_at = NOW()
         WHERE id = $1 AND venue_id = $2
         RETURNING *`,
        [
          resourceId,
          venueId,
          merged.name,
          merged.sportSlug || null,
          merged.pricePerHour,
          merged.weekendPricePerHour ?? null,
          merged.withLightsPricePerHour ?? null,
          merged.weekendWithLightsPricePerHour ?? null,
          merged.isActive,
          merged.status,
          merged.maintenanceReason || null,
          JSON.stringify(merged.maintenanceWindows || []),
        ]
      );
      return updated.rows[0] ? mapResource(updated.rows[0]) : null;
    });
  }

  public async deleteVenueResource(resourceId: string, venueId: string): Promise<{ ok: boolean; error?: string }> {
    return this.withTx(async (client) => {
      const targetRes = await client.query(
        `SELECT id FROM venue_resources WHERE id = $1 AND venue_id = $2 FOR UPDATE`,
        [resourceId, venueId]
      );
      if ((targetRes.rowCount || 0) === 0) {
        return { ok: false, error: 'Resource not found for this venue.' };
      }
      const countRes = await client.query(`SELECT COUNT(*)::int AS cnt FROM venue_resources WHERE venue_id = $1`, [
        venueId,
      ]);
      if (Number(countRes.rows[0]?.cnt || 0) <= 1) {
        return { ok: false, error: 'Cannot delete the only remaining resource for a venue.' };
      }
      const activeRes = await client.query(
        `SELECT 1 FROM bookings
         WHERE venue_id = $1 AND resource_id = $2 AND status IN ('confirmed', 'pending_payment')
         LIMIT 1`,
        [venueId, resourceId]
      );
      if ((activeRes.rowCount || 0) > 0) {
        return { ok: false, error: 'Cannot delete a resource with active or pending bookings.' };
      }
      await client.query(`DELETE FROM venue_resources WHERE id = $1 AND venue_id = $2`, [resourceId, venueId]);
      return { ok: true };
    });
  }

  // =========================================================
  // SLOTS & MULTI-INSTANCE TRANSACTIONAL BOOKING ENGINE
  // =========================================================
  public async expireStaleHolds(_persist: boolean = true): Promise<number> {
    const client = await this.pool.connect();
    try {
      return await this.expireStaleHoldsWithClient(client);
    } finally {
      client.release();
    }
  }

  public async getVenueSlots(
    venueId: string,
    date: string,
    resourceId?: string,
    withLights: boolean = false
  ): Promise<SlotAvailability[]> {
    await this.expireStaleHolds();
    const venue = await this.getVenueById(venueId);
    if (!venue) return [];

    const resources = venue.resources && venue.resources.length > 0 ? venue.resources : await this.getVenueResources(venueId);
    const resource = resourceId
      ? resources.find((r) => r.id === resourceId)
      : resources.find((r) => r.isActive && r.status === 'active' && r.isDefault) ||
        resources.find((r) => r.isActive && r.status === 'active') ||
        resources[0];
    if (resourceId && !resource) return [];

    const targetResourceId = resource?.id || `res_default_${venueId}`;
    const res = await this.pool.query(
      `SELECT * FROM bookings
       WHERE venue_id = $1 AND resource_id = $2 AND booking_date = $3
         AND (
           status IN ('confirmed', 'completed')
           OR (status = 'pending_payment' AND (hold_expires_at IS NULL OR hold_expires_at >= NOW()))
         )`,
      [venueId, targetResourceId, date]
    );
    return buildSlotAvailabilityList(venue, date, res.rows.map(mapBooking), resource, withLights);
  }

  public async createBookingAtomic(
    venueId: string,
    bookingBuilder: (venue: Venue, resource: VenueResource) => Booking,
    resourceId?: string,
    sportSlug?: string
  ): Promise<{ ok: true; booking: Booking } | { ok: false; status: number; error: string }> {
    try {
      return await this.withTx(async (client) => {
        await this.expireStaleHoldsWithClient(client);

        const venueRes = await client.query(`SELECT * FROM venues WHERE id = $1 FOR SHARE`, [venueId]);
        if ((venueRes.rowCount || 0) === 0) {
          return { ok: false, status: 404, error: 'Venue does not exist.' };
        }
        const venue = mapVenue(venueRes.rows[0]);
        if (!venue.isActive || !venue.isVerified || venue.verificationStatus !== 'verified' || venue.isCommissionBlocked) {
          return { ok: false, status: 400, error: 'This venue is currently unavailable for bookings.' };
        }

        const cleanRequestedSport = sportSlug ? sportSlug.trim().toLowerCase() : undefined;
        if (
          cleanRequestedSport &&
          Array.isArray(venue.sports) &&
          venue.sports.length > 0 &&
          !venue.sports.includes(cleanRequestedSport)
        ) {
          return {
            ok: false,
            status: 400,
            error: `Selected sport "${cleanRequestedSport}" is not offered at ${venue.name}.`,
          };
        }

        // Lock ONLY the specific bookable resource row so concurrent bookings on OTHER resources proceed independently
        const resourceRes = resourceId
          ? await client.query(
              `SELECT * FROM venue_resources WHERE id = $1 AND venue_id = $2 FOR UPDATE`,
              [resourceId, venueId]
            )
          : cleanRequestedSport
            ? await client.query(
                `SELECT * FROM venue_resources
                 WHERE venue_id = $1 AND (LOWER(sport_slug) = $2 OR sport_slug IS NULL)
                 ORDER BY (LOWER(sport_slug) = $2) DESC, (status = 'active' AND is_active = TRUE) DESC, is_default DESC, name ASC
                 LIMIT 1
                 FOR UPDATE`,
                [venueId, cleanRequestedSport]
              )
            : await client.query(
                `SELECT * FROM venue_resources
                 WHERE venue_id = $1
                 ORDER BY (status = 'active' AND is_active = TRUE) DESC, is_default DESC, name ASC
                 LIMIT 1
                 FOR UPDATE`,
                [venueId]
              );
        if ((resourceRes.rowCount || 0) === 0) {
          return {
            ok: false,
            status: resourceId ? 404 : 400,
            error: resourceId
              ? 'Selected resource does not exist for this venue.'
              : `No bookable resource configured for "${cleanRequestedSport || 'requested sport'}" at ${venue.name}.`,
          };
        }
        const resource = mapResource(resourceRes.rows[0]);

        const checkSportMismatch = (targetSport?: string): string | null => {
          const cleanSport = targetSport ? targetSport.trim().toLowerCase() : '';
          if (!cleanSport) return null;
          if (Array.isArray(venue.sports) && venue.sports.length > 0 && !venue.sports.includes(cleanSport)) {
            return `Selected sport "${cleanSport}" is not offered at ${venue.name}.`;
          }
          if (resource.sportSlug && resource.sportSlug.trim().toLowerCase() !== cleanSport) {
            return `Resource "${resource.name}" is dedicated to "${resource.sportSlug}" and cannot be booked for "${cleanSport}".`;
          }
          return null;
        };

        const preMismatch = checkSportMismatch(cleanRequestedSport);
        if (preMismatch) {
          return { ok: false, status: 400, error: preMismatch };
        }

        if (resource.status === 'disabled' || (!resource.isActive && resource.status !== 'maintenance')) {
          return {
            ok: false,
            status: 400,
            error: `Resource "${resource.name}" is currently disabled and unavailable for booking.`,
          };
        }
        if (resource.status === 'maintenance') {
          return {
            ok: false,
            status: 409,
            error: `Resource "${resource.name}" is currently under maintenance${resource.maintenanceReason ? ` (${resource.maintenanceReason})` : ''}.`,
          };
        }

        const finalBooking = bookingBuilder(venue, resource);
        if (!finalBooking.resourceId) finalBooking.resourceId = resource.id;
        if (!finalBooking.resourceName) finalBooking.resourceName = resource.name;

        const builderMismatch = checkSportMismatch(finalBooking.sportSlug);
        if (builderMismatch) {
          return { ok: false, status: 400, error: builderMismatch };
        }

        if (finalBooking.startHour < venue.openHour || finalBooking.endHour > venue.closeHour) {
          return {
            ok: false,
            status: 400,
            error: `Selected time outside venue operating hours (${venue.openHour}:00 - ${venue.closeHour}:00).`,
          };
        }

        const maintenanceConflict = (resource.maintenanceWindows || []).find(
          (w) =>
            w.date === finalBooking.date &&
            finalBooking.startHour < w.endHour &&
            finalBooking.endHour > w.startHour
        );
        if (maintenanceConflict) {
          return {
            ok: false,
            status: 409,
            error: `Resource "${resource.name}" is scheduled for maintenance from ${maintenanceConflict.startHour}:00 to ${maintenanceConflict.endHour}:00.`,
          };
        }

        const slotStartMs = istSlotToEpochMs(finalBooking.date, finalBooking.startHour);
        if (slotStartMs <= Date.now()) {
          return { ok: false, status: 400, error: 'Selected time slot has already passed.' };
        }

        // Check active overlapping slots inside SERIALIZABLE tx scoped to THIS resource_id (plus GiST exclusion constraint)
        const conflictRes = await client.query(
          `SELECT id FROM bookings
           WHERE venue_id = $1 AND resource_id = $2 AND booking_date = $3
             AND (
               status IN ('confirmed', 'completed')
               OR (status = 'pending_payment' AND (hold_expires_at IS NULL OR hold_expires_at >= NOW()))
             )
             AND start_hour < $5 AND end_hour > $4
           LIMIT 1`,
          [venue.id, finalBooking.resourceId, finalBooking.date, finalBooking.startHour, finalBooking.endHour]
        );
        if ((conflictRes.rowCount || 0) > 0) {
          return {
            ok: false,
            status: 409,
            error: `Slot ${finalBooking.startHour}:00 - ${finalBooking.endHour}:00 on ${resource.name} is already reserved or held. Please select another time.`,
          };
        }

        const inserted = await this.insertBookingWithClient(client, finalBooking);
        return { ok: true, booking: inserted };
      }, true);
    } catch (err: any) {
      // 23P01 = exclusion_violation, 40001 = serialization_failure, 23505 = unique_violation
      if (err?.code === '23P01' || err?.code === '40001' || err?.code === '23505') {
        return {
          ok: false,
          status: 409,
          error: 'Slot was just reserved by another concurrent request. Please select another time.',
        };
      }
      throw err;
    }
  }

  private async insertBookingWithClient(client: PoolClient, b: Booking): Promise<Booking> {
    const res = await client.query(
      `INSERT INTO bookings (
        id, booking_ref, user_id, user_email, venue_id, venue_name, venue_area,
        sport_slug, sport_name, booking_date, start_hour, end_hour, hours,
        player_name, player_phone, players_count, base_amount, platform_commission,
        amount, turf_earnings, status, payment_status, payment_method,
        hold_expires_at, utr_reference, guest_access_token_hash,
        razorpay_order_id, razorpay_order_amount_paise, razorpay_currency,
        razorpay_payment_id, razorpay_refund_id, processed_refund_ids,
        refund_status, requested_refund_amount, pending_refund_amount, failed_refund_amount, refund_requests,
        refund_amount, refunded_at,
        manual_refund_confirmed_by, manual_refund_confirmed_at,
        commission_reversed, requires_admin_resolution, resolution_note,
        paid_at, cancelled_at, notes,
        venue_owner_upi_id, commission_settled, is_owner_blocked, block_reason,
        owner_whatsapp_alert_url, created_at, resource_id, resource_name, with_lights
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
        $21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32::jsonb,$33,$34,$35,$36,$37::jsonb,$38,$39,$40,$41,$42,$43,$44,$45,$46,$47,$48,$49,$50,$51,$52,$53,$54,$55,$56
      ) RETURNING *`,
      [
        b.id,
        b.bookingRef,
        b.userId,
        b.userEmail,
        b.venueId,
        b.venueName,
        b.venueArea,
        b.sportSlug,
        b.sportName,
        b.date,
        b.startHour,
        b.endHour,
        b.hours,
        b.playerName,
        b.playerPhone,
        b.playersCount || 2,
        b.baseAmount ?? 0,
        b.platformCommission ?? 0,
        b.amount,
        b.turfEarnings ?? b.baseAmount ?? 0,
        b.status,
        b.paymentStatus,
        b.paymentMethod,
        b.holdExpiresAt || null,
        b.utrReference || null,
        b.guestAccessTokenHash || null,
        b.razorpayOrderId || null,
        b.razorpayOrderAmountPaise ?? null,
        b.razorpayCurrency || 'INR',
        b.razorpayPaymentId || null,
        b.razorpayRefundId || null,
        JSON.stringify(b.processedRefundIds || []),
        b.refundStatus || 'none',
        b.requestedRefundAmount ?? 0,
        b.pendingRefundAmount ?? 0,
        b.failedRefundAmount ?? 0,
        JSON.stringify(b.refundRequests || []),
        b.refundAmount ?? null,
        b.refundedAt || null,
        b.manualRefundConfirmedBy || null,
        b.manualRefundConfirmedAt || null,
        b.commissionReversed ?? 0,
        Boolean(b.requiresAdminResolution),
        b.resolutionNote || null,
        b.paidAt || null,
        b.cancelledAt || null,
        b.notes || null,
        b.venueOwnerUpiId || null,
        Boolean(b.commissionSettled),
        Boolean(b.isOwnerBlocked),
        b.blockReason || null,
        b.ownerWhatsAppAlertUrl || null,
        b.createdAt || new Date().toISOString(),
        b.resourceId || `res_default_${b.venueId}`,
        b.resourceName || null,
        Boolean(b.withLights),
      ]
    );
    return mapBooking(res.rows[0]);
  }

  public async getUserBookings(userId: string): Promise<Booking[]> {
    await this.expireStaleHolds();
    const res = await this.pool.query(
      `SELECT * FROM bookings WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId]
    );
    return res.rows.map(mapBooking);
  }

  public async getOwnerBookings(ownerId: string): Promise<Booking[]> {
    await this.expireStaleHolds();
    const res = await this.pool.query(
      `SELECT b.* FROM bookings b
       INNER JOIN venues v ON v.id = b.venue_id
       WHERE v.owner_id = $1
       ORDER BY b.created_at DESC`,
      [ownerId]
    );
    return res.rows.map(mapBooking);
  }

  public async getAllBookingsForAdmin(): Promise<Booking[]> {
    await this.expireStaleHolds();
    const res = await this.pool.query(`SELECT * FROM bookings ORDER BY created_at DESC`);
    return res.rows.map(mapBooking);
  }

  public async getBookingById(id: string): Promise<Booking | undefined> {
    const res = await this.pool.query(`SELECT * FROM bookings WHERE id = $1 LIMIT 1`, [id]);
    return res.rows[0] ? mapBooking(res.rows[0]) : undefined;
  }

  public async findBookingByRef(bookingRef: string): Promise<Booking | undefined> {
    const res = await this.pool.query(
      `SELECT * FROM bookings WHERE UPPER(booking_ref) = UPPER($1) LIMIT 1`,
      [bookingRef.trim()]
    );
    return res.rows[0] ? mapBooking(res.rows[0]) : undefined;
  }

  public async findBookingByRazorpayOrderId(orderId: string): Promise<Booking | undefined> {
    const res = await this.pool.query(
      `SELECT * FROM bookings WHERE razorpay_order_id = $1 LIMIT 1`,
      [orderId]
    );
    return res.rows[0] ? mapBooking(res.rows[0]) : undefined;
  }

  public async findBookingByRazorpayPaymentId(paymentId: string): Promise<Booking | undefined> {
    const res = await this.pool.query(
      `SELECT * FROM bookings WHERE razorpay_payment_id = $1 LIMIT 1`,
      [paymentId]
    );
    return res.rows[0] ? mapBooking(res.rows[0]) : undefined;
  }

  public async isUtrAlreadyUsed(utr: string, excludeBookingId?: string): Promise<boolean> {
    const clean = utr.trim().toUpperCase();
    const res = await this.pool.query(
      `SELECT 1 FROM bookings
       WHERE UPPER(utr_reference) = $1
         AND id <> $2
         AND status NOT IN ('cancelled', 'expired')
       LIMIT 1`,
      [clean, excludeBookingId || '']
    );
    return (res.rowCount || 0) > 0;
  }

  private async saveBookingUpdatesWithClient(client: PoolClient, booking: Booking): Promise<Booking> {
    const res = await client.query(
      `UPDATE bookings SET
        status=$2, payment_status=$3, payment_method=$4, hold_expires_at=$5,
        utr_reference=$6, razorpay_order_id=$7, razorpay_order_amount_paise=$8, razorpay_currency=$9,
        razorpay_payment_id=$10, razorpay_refund_id=$11, processed_refund_ids=$12::jsonb,
        refund_status=$13, requested_refund_amount=$14, pending_refund_amount=$15,
        failed_refund_amount=$16, refund_requests=$17::jsonb,
        refund_amount=$18, refunded_at=$19,
        commission_reversed=$20, requires_admin_resolution=$21, resolution_note=$22,
        paid_at=$23, cancelled_at=$24, notes=$25, commission_settled=$26
       WHERE id=$1
       RETURNING *`,
      [
        booking.id,
        booking.status,
        booking.paymentStatus,
        booking.paymentMethod,
        booking.holdExpiresAt || null,
        booking.utrReference || null,
        booking.razorpayOrderId || null,
        booking.razorpayOrderAmountPaise ?? null,
        booking.razorpayCurrency || 'INR',
        booking.razorpayPaymentId || null,
        booking.razorpayRefundId || null,
        JSON.stringify(booking.processedRefundIds || []),
        booking.refundStatus || 'none',
        booking.requestedRefundAmount ?? 0,
        booking.pendingRefundAmount ?? 0,
        booking.failedRefundAmount ?? 0,
        JSON.stringify(booking.refundRequests || []),
        booking.refundAmount ?? null,
        booking.refundedAt || null,
        booking.commissionReversed ?? 0,
        Boolean(booking.requiresAdminResolution),
        booking.resolutionNote || null,
        booking.paidAt || null,
        booking.cancelledAt || null,
        booking.notes || null,
        Boolean(booking.commissionSettled),
      ]
    );
    return res.rows[0] ? mapBooking(res.rows[0]) : booking;
  }

  public async saveBookingUpdates(booking: Booking): Promise<Booking> {
    const client = await this.pool.connect();
    try {
      return await this.saveBookingUpdatesWithClient(client, booking);
    } finally {
      client.release();
    }
  }

  public async reserveRefundRequest(input: ReserveRefundInput): Promise<ReserveRefundResult> {
    return this.withTx(async (client) => {
      const bRes = await client.query(`SELECT * FROM bookings WHERE id = $1 FOR UPDATE`, [input.bookingId]);
      if ((bRes.rowCount || 0) === 0) {
        return { ok: false, status: 404, error: 'Booking not found.' };
      }

      const booking = mapBooking(bRes.rows[0]);
      const result = applyReserveRefund(booking, input);
      if (!result.ok) {
        return result;
      }

      if (!result.idempotentReplay) {
        const upd = await client.query(
          `UPDATE bookings
           SET refund_status = $2,
               requested_refund_amount = $3,
               pending_refund_amount = $4,
               failed_refund_amount = $5,
               refund_requests = $6::jsonb
           WHERE id = $1
           RETURNING *`,
          [
            booking.id,
            result.booking.refundStatus || 'refund_initiated',
            result.booking.requestedRefundAmount ?? 0,
            result.booking.pendingRefundAmount ?? 0,
            result.booking.failedRefundAmount ?? 0,
            JSON.stringify(result.booking.refundRequests || []),
          ]
        );
        result.booking = upd.rows[0] ? mapBooking(upd.rows[0]) : result.booking;
      }

      return result;
    });
  }

  private async finalizeRefundRequestWithClient(
    client: PoolClient,
    input: FinalizeRefundInput
  ): Promise<Booking | null> {
    const bRes = await client.query(`SELECT * FROM bookings WHERE id = $1 FOR UPDATE`, [input.bookingId]);
    if ((bRes.rowCount || 0) === 0) return null;

    const current = mapBooking(bRes.rows[0]);
    const plan = applyFinalizeRefund(current, input);
    if (!plan.changed) {
      return plan.booking;
    }

    if (plan.shouldReverseCommission) {
      const reversedAmt = await this.reverseCommissionTx(client, plan.booking, input.actorId, plan.reverseRatio);
      if (reversedAmt > 0) {
        plan.booking.commissionReversed = roundCurrency((plan.booking.commissionReversed || 0) + reversedAmt);
      }
    }

    const upd = await client.query(
      `UPDATE bookings SET
        status=$2, payment_status=$3, cancelled_at=$4,
        refund_status=$5, razorpay_refund_id=$6, processed_refund_ids=$7::jsonb,
        requested_refund_amount=$8, pending_refund_amount=$9, failed_refund_amount=$10, refund_requests=$11::jsonb,
        refund_amount=$12, refunded_at=$13, commission_reversed=$14,
        requires_admin_resolution=$15, resolution_note=$16
       WHERE id=$1
       RETURNING *`,
      [
        plan.booking.id,
        plan.booking.status,
        plan.booking.paymentStatus,
        plan.booking.cancelledAt || null,
        plan.booking.refundStatus || 'none',
        plan.booking.razorpayRefundId || null,
        JSON.stringify(plan.booking.processedRefundIds || []),
        plan.booking.requestedRefundAmount ?? 0,
        plan.booking.pendingRefundAmount ?? 0,
        plan.booking.failedRefundAmount ?? 0,
        JSON.stringify(plan.booking.refundRequests || []),
        plan.booking.refundAmount ?? null,
        plan.booking.refundedAt || null,
        plan.booking.commissionReversed ?? 0,
        Boolean(plan.booking.requiresAdminResolution),
        plan.booking.resolutionNote || null,
      ]
    );
    return upd.rows[0] ? mapBooking(upd.rows[0]) : plan.booking;
  }

  public async finalizeRefundRequest(input: FinalizeRefundInput): Promise<Booking | null> {
    return this.withTx((client) => this.finalizeRefundRequestWithClient(client, input));
  }

  public async confirmManualRefund(input: ConfirmManualRefundInput): Promise<ConfirmManualRefundResult> {
    return this.withTx(async (client) => {
      const bRes = await client.query(`SELECT * FROM bookings WHERE id = $1 FOR UPDATE`, [input.bookingId]);
      if ((bRes.rowCount || 0) === 0) {
        return { ok: false, status: 404, error: 'Booking not found.' };
      }

      const current = mapBooking(bRes.rows[0]);
      const plan = applyConfirmManualRefund(current, input);
      if (!plan.ok) {
        return { ok: false, status: plan.status, error: plan.error, booking: plan.booking };
      }

      const reversedAmt = await this.reverseCommissionTx(client, plan.booking, input.actorId, plan.reverseRatio);
      if (reversedAmt > 0) {
        plan.booking.commissionReversed = roundCurrency((plan.booking.commissionReversed || 0) + reversedAmt);
      }

      const upd = await client.query(
        `UPDATE bookings SET
          status=$2, payment_status=$3, cancelled_at=$4,
          refund_status=$5, requested_refund_amount=$6, pending_refund_amount=$7,
          failed_refund_amount=$8, refund_requests=$9::jsonb,
          refund_amount=$10, refunded_at=$11,
          manual_refund_confirmed_by=$12, manual_refund_confirmed_at=$13,
          commission_reversed=$14
         WHERE id=$1
         RETURNING *`,
        [
          plan.booking.id,
          plan.booking.status,
          plan.booking.paymentStatus,
          plan.booking.cancelledAt || null,
          plan.booking.refundStatus || 'refunded',
          plan.booking.requestedRefundAmount ?? 0,
          plan.booking.pendingRefundAmount ?? 0,
          plan.booking.failedRefundAmount ?? 0,
          JSON.stringify(plan.booking.refundRequests || []),
          plan.booking.refundAmount ?? null,
          plan.booking.refundedAt || null,
          plan.booking.manualRefundConfirmedBy || null,
          plan.booking.manualRefundConfirmedAt || null,
          plan.booking.commissionReversed ?? 0,
        ]
      );
      const savedBooking = upd.rows[0] ? mapBooking(upd.rows[0]) : plan.booking;
      const auditRes = await client.query(
        `INSERT INTO manual_refund_audits (
          id, booking_id, refund_request_id, refund_amount, payment_method,
          reference, confirmed_by, confirmed_at, previous_refund_status, resulting_refund_status
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        RETURNING *`,
        [
          plan.auditRecord.id,
          plan.auditRecord.bookingId,
          plan.auditRecord.refundRequestId,
          plan.auditRecord.refundAmount,
          plan.auditRecord.paymentMethod,
          plan.auditRecord.reference,
          plan.auditRecord.confirmedBy,
          plan.auditRecord.confirmedAt,
          plan.auditRecord.previousRefundStatus,
          plan.auditRecord.resultingRefundStatus,
        ]
      );
      const savedAudit = auditRes.rows[0] ? mapManualRefundAudit(auditRes.rows[0]) : plan.auditRecord;

      return {
        ok: true,
        status: 200,
        booking: savedBooking,
        confirmedRequest: plan.confirmedRequest,
        auditRecord: savedAudit,
        message: `Manual refund of ₹${plan.confirmedDelta} confirmed by ${input.actorId} for ${savedBooking.bookingRef}.`,
      };
    });
  }

  public async getManualRefundAudits(filter?: { bookingId?: string }): Promise<ManualRefundAuditRecord[]> {
    const res = filter?.bookingId
      ? await this.pool.query(
          `SELECT * FROM manual_refund_audits WHERE booking_id = $1 ORDER BY confirmed_at DESC`,
          [filter.bookingId]
        )
      : await this.pool.query(`SELECT * FROM manual_refund_audits ORDER BY confirmed_at DESC`);
    return res.rows.map(mapManualRefundAudit);
  }

  private async recordCommissionAccrualTx(client: PoolClient, booking: Booking, actorId?: string): Promise<void> {
    if (booking.isOwnerBlocked) return;
    const dupRes = await client.query(
      `SELECT 1 FROM commission_ledger WHERE booking_id = $1 AND type = 'accrual' AND status = 'accrued' LIMIT 1`,
      [booking.id]
    );
    if ((dupRes.rowCount || 0) > 0) return;

    const vRes = await client.query(`SELECT * FROM venues WHERE id = $1 FOR UPDATE`, [booking.venueId]);
    if ((vRes.rowCount || 0) === 0) return;
    const venue = mapVenue(vRes.rows[0]);

    const rate = venue.commissionRate || 0.05;
    const base = booking.baseAmount ?? booking.turfEarnings ?? booking.amount;
    const commission = roundCurrency(booking.platformCommission ?? Math.round(base * rate));
    const newUnpaid = roundCurrency((venue.unpaidCommission || 0) + commission);
    const threshold = venue.commissionThreshold || 300;
    const blocked = newUnpaid >= threshold ? true : venue.isCommissionBlocked;
    const active = newUnpaid >= threshold ? false : venue.isActive;

    await client.query(
      `UPDATE venues SET unpaid_commission = $2, is_commission_blocked = $3, is_active = $4, updated_at = NOW() WHERE id = $1`,
      [venue.id, newUnpaid, blocked, active]
    );

    await client.query(
      `INSERT INTO commission_ledger (id, venue_id, venue_name, owner_id, booking_id, booking_ref, type, gross_amount, turf_earnings, commission_rate, commission_amount, status, actor_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,'accrual',$7,$8,$9,$10,'accrued',$11,NOW())`,
      [
        `com_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        venue.id,
        venue.name,
        venue.ownerId,
        booking.id,
        booking.bookingRef,
        booking.amount,
        booking.turfEarnings ?? base,
        rate,
        commission,
        actorId || null,
      ]
    );
  }

  private async reverseCommissionTx(
    client: PoolClient,
    booking: Booking,
    actorId?: string,
    ratio: number = 1
  ): Promise<number> {
    const accRes = await client.query(
      `SELECT * FROM commission_ledger WHERE booking_id = $1 AND type = 'accrual' AND status = 'accrued' FOR UPDATE`,
      [booking.id]
    );
    if ((accRes.rowCount || 0) === 0) return 0;

    const accrued = mapLedger(accRes.rows[0]);
    const boundedRatio = Math.min(1, Math.max(0, ratio));
    const alreadyReversed = roundCurrency(booking.commissionReversed || 0);
    const maxReversible = roundCurrency(Math.max(0, accrued.commissionAmount - alreadyReversed));
    const reverseAmount = Math.min(maxReversible, roundCurrency(accrued.commissionAmount * boundedRatio));
    if (reverseAmount <= 0) return 0;

    if (alreadyReversed + reverseAmount >= accrued.commissionAmount - 0.01) {
      await client.query(`UPDATE commission_ledger SET status = 'reversed' WHERE id = $1`, [accrued.id]);
    }

    const vRes = await client.query(`SELECT * FROM venues WHERE id = $1 FOR UPDATE`, [booking.venueId]);
    let ownerId = '';
    if ((vRes.rowCount || 0) > 0) {
      const venue = mapVenue(vRes.rows[0]);
      ownerId = venue.ownerId;
      if (!booking.commissionSettled) {
        const newUnpaid = roundCurrency(Math.max(0, (venue.unpaidCommission || 0) - reverseAmount));
        const threshold = venue.commissionThreshold || 300;
        const stillBlocked = newUnpaid < threshold ? false : venue.isCommissionBlocked;
        const active =
          newUnpaid < threshold && venue.isCommissionBlocked && venue.verificationStatus === 'verified'
            ? true
            : venue.isActive;

        await client.query(
          `UPDATE venues SET unpaid_commission = $2, is_commission_blocked = $3, is_active = $4, updated_at = NOW() WHERE id = $1`,
          [venue.id, newUnpaid, stillBlocked, active]
        );
      }
    }

    await client.query(
      `INSERT INTO commission_ledger (id, venue_id, venue_name, owner_id, booking_id, booking_ref, type, gross_amount, turf_earnings, commission_rate, commission_amount, status, reference, actor_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,'reversal',$7,$8,$9,$10,'reversed',$11,$12,NOW())`,
      [
        `com_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        booking.venueId,
        booking.venueName,
        ownerId,
        booking.id,
        booking.bookingRef,
        booking.amount,
        booking.turfEarnings ?? booking.baseAmount ?? 0,
        accrued.commissionRate,
        -reverseAmount,
        `REFUND_${booking.bookingRef}`,
        actorId || null,
      ]
    );

    return reverseAmount;
  }

  private async updateBookingStatusWithClient(
    client: PoolClient,
    bookingId: string,
    status: Booking['status'],
    paymentStatus?: Booking['paymentStatus'],
    actorId?: string,
    refundDetails?: RefundTransitionDetails
  ): Promise<Booking | null> {
    const bRes = await client.query(`SELECT * FROM bookings WHERE id = $1 FOR UPDATE`, [bookingId]);
    if ((bRes.rowCount || 0) === 0) return null;

    const booking = mapBooking(bRes.rows[0]);
    const prevPaymentStatus = booking.paymentStatus;
    const ratio = refundDetails?.commissionReverseRatio ?? 1;
    booking.status = status;

    if (status === 'confirmed' || status === 'completed') {
      booking.holdExpiresAt = undefined;
    }

    if (status === 'cancelled') {
      booking.cancelledAt = booking.cancelledAt || new Date().toISOString();
      if (prevPaymentStatus === 'paid') {
        if (refundDetails?.refundStatus === 'refunded') {
          booking.paymentStatus = paymentStatus || 'refunded';
          booking.refundStatus = 'refunded';
          const reversedAmt = await this.reverseCommissionTx(client, booking, actorId, ratio);
          if (reversedAmt > 0) {
            booking.commissionReversed = roundCurrency((booking.commissionReversed || 0) + reversedAmt);
          }
        } else {
          booking.paymentStatus = 'paid';
          booking.refundStatus =
            refundDetails?.refundStatus ||
            (booking.refundStatus && booking.refundStatus !== 'none' ? booking.refundStatus : 'manual_refund_required');
        }
      } else if (paymentStatus) {
        booking.paymentStatus = paymentStatus;
      }
    } else if (paymentStatus) {
      booking.paymentStatus = paymentStatus;
      if (paymentStatus === 'paid' && prevPaymentStatus !== 'paid') {
        booking.paidAt = new Date().toISOString();
        booking.holdExpiresAt = undefined;
        await this.recordCommissionAccrualTx(client, booking, actorId);
      } else if (
        prevPaymentStatus === 'paid' &&
        (paymentStatus === 'refunded' ||
          (Boolean(refundDetails?.commissionReverseRatio) &&
            refundDetails?.refundStatus !== 'refund_failed' &&
            refundDetails?.refundStatus !== 'refund_initiated'))
      ) {
        booking.refundStatus = refundDetails?.refundStatus || 'refunded';
        const reversedAmt = await this.reverseCommissionTx(client, booking, actorId, ratio);
        if (reversedAmt > 0) {
          booking.commissionReversed = roundCurrency((booking.commissionReversed || 0) + reversedAmt);
        }
      }
    }

    if (refundDetails) {
      if (refundDetails.refundStatus) booking.refundStatus = refundDetails.refundStatus;
      if (refundDetails.razorpayRefundId) booking.razorpayRefundId = refundDetails.razorpayRefundId;
      if (refundDetails.refundIdToRecord) {
        booking.processedRefundIds = Array.from(
          new Set([...(booking.processedRefundIds || []), refundDetails.refundIdToRecord])
        );
      }
      if (refundDetails.refundAmount !== undefined) booking.refundAmount = refundDetails.refundAmount;
      if (refundDetails.refundedAt) booking.refundedAt = refundDetails.refundedAt;
      if (refundDetails.requiresAdminResolution !== undefined) {
        booking.requiresAdminResolution = refundDetails.requiresAdminResolution;
      }
      if (refundDetails.resolutionNote !== undefined) {
        booking.resolutionNote = refundDetails.resolutionNote;
      }
    }

    const upd = await client.query(
      `UPDATE bookings SET
        status=$2, payment_status=$3, hold_expires_at=$4, cancelled_at=$5, paid_at=$6,
        refund_status=$7, razorpay_refund_id=$8, processed_refund_ids=$9::jsonb,
        refund_amount=$10, refunded_at=$11, commission_reversed=$12,
        requires_admin_resolution=$13, resolution_note=$14
       WHERE id=$1
       RETURNING *`,
      [
        booking.id,
        booking.status,
        booking.paymentStatus,
        booking.holdExpiresAt || null,
        booking.cancelledAt || null,
        booking.paidAt || null,
        booking.refundStatus || 'none',
        booking.razorpayRefundId || null,
        JSON.stringify(booking.processedRefundIds || []),
        booking.refundAmount ?? null,
        booking.refundedAt || null,
        booking.commissionReversed ?? 0,
        Boolean(booking.requiresAdminResolution),
        booking.resolutionNote || null,
      ]
    );
    return mapBooking(upd.rows[0]);
  }

  public async updateBookingStatus(
    bookingId: string,
    status: Booking['status'],
    paymentStatus?: Booking['paymentStatus'],
    actorId?: string,
    refundDetails?: RefundTransitionDetails
  ): Promise<Booking | null> {
    return this.withTx((client) =>
      this.updateBookingStatusWithClient(client, bookingId, status, paymentStatus, actorId, refundDetails)
    );
  }

  // =========================================================
  // COMMISSION SETTLEMENTS
  // =========================================================
  public async settleCommission(
    venueId: string,
    requestedAmount: number,
    ref: string,
    actorId: string
  ): Promise<
    | { ok: true; venue: Venue; settlement: SettlementRecord; message: string }
    | { ok: false; status: number; error: string }
  > {
    try {
      return await this.withTx(async (client) => {
        const vRes = await client.query(`SELECT * FROM venues WHERE id = $1 FOR UPDATE`, [venueId]);
        if ((vRes.rowCount || 0) === 0) {
          return { ok: false, status: 404, error: 'Venue not found.' };
        }
        const venue = mapVenue(vRes.rows[0]);
        const currentUnpaid = roundCurrency(venue.unpaidCommission || 0);
        if (currentUnpaid <= 0) {
          return { ok: false, status: 400, error: 'No unpaid platform commission due for this venue.' };
        }

        const cleanRef = (ref || '').trim();
        if (!cleanRef || cleanRef.length < 4) {
          return { ok: false, status: 400, error: 'Valid settlement transaction reference ID is required.' };
        }

        const dupRes = await client.query(
          `SELECT 1 FROM settlements WHERE venue_id = $1 AND LOWER(reference) = LOWER($2) LIMIT 1`,
          [venueId, cleanRef]
        );
        if ((dupRes.rowCount || 0) > 0) {
          return {
            ok: false,
            status: 409,
            error: `Settlement reference "${cleanRef}" has already been recorded (duplicate settlement prevented).`,
          };
        }

        const settledAmount = requestedAmount > 0 ? Math.min(roundCurrency(requestedAmount), currentUnpaid) : currentUnpaid;
        const remaining = roundCurrency(Math.max(0, currentUnpaid - settledAmount));

        let nextThreshold = venue.commissionThreshold || 300;
        if (settledAmount >= 200 && nextThreshold < 1000) nextThreshold = 1000;
        const nextBlocked = remaining < nextThreshold && venue.isCommissionBlocked ? false : venue.isCommissionBlocked;
        const nextActive =
          remaining < nextThreshold && venue.isCommissionBlocked && venue.verificationStatus === 'verified'
            ? true
            : venue.isActive;

        const updVenueRes = await client.query(
          `UPDATE venues
           SET unpaid_commission = $2, commission_threshold = $3, is_commission_blocked = $4, is_active = $5, updated_at = NOW()
           WHERE id = $1
           RETURNING *`,
          [venueId, remaining, nextThreshold, nextBlocked, nextActive]
        );

        if (remaining === 0) {
          await client.query(
            `UPDATE bookings SET commission_settled = TRUE WHERE venue_id = $1 AND payment_status = 'paid' AND commission_settled = FALSE`,
            [venueId]
          );
        }

        const stlRes = await client.query(
          `INSERT INTO settlements (id, venue_id, venue_name, owner_id, amount, reference, status, settled_by, settled_at)
           VALUES ($1,$2,$3,$4,$5,$6,'completed',$7,NOW())
           RETURNING *`,
          [
            `stl_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            venue.id,
            venue.name,
            venue.ownerId,
            settledAmount,
            cleanRef,
            actorId,
          ]
        );

        await client.query(
          `INSERT INTO commission_ledger (id, venue_id, venue_name, owner_id, type, gross_amount, turf_earnings, commission_rate, commission_amount, status, reference, actor_id, created_at)
           VALUES ($1,$2,$3,$4,'settlement',$5,0,$6,$7,'settled',$8,$9,NOW())`,
          [
            `com_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            venue.id,
            venue.name,
            venue.ownerId,
            settledAmount,
            venue.commissionRate || 0.05,
            -settledAmount,
            cleanRef,
            actorId,
          ]
        );

        return {
          ok: true,
          venue: mapVenue(updVenueRes.rows[0]),
          settlement: mapSettlement(stlRes.rows[0]),
          message: `Commission of ₹${settledAmount} settled! Remaining due: ₹${remaining}. (Ref: ${cleanRef})`,
        };
      });
    } catch (err: any) {
      if (err?.code === '23505') {
        return {
          ok: false,
          status: 409,
          error: `Settlement reference "${ref.trim()}" has already been recorded (duplicate settlement prevented).`,
        };
      }
      throw err;
    }
  }

  public async getCommissionLedger(filter?: { ownerId?: string; venueId?: string }): Promise<CommissionLedgerEntry[]> {
    const clauses: string[] = [];
    const params: any[] = [];
    if (filter?.ownerId) {
      params.push(filter.ownerId);
      clauses.push(`owner_id = $${params.length}`);
    }
    if (filter?.venueId) {
      params.push(filter.venueId);
      clauses.push(`venue_id = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.pool.query(`SELECT * FROM commission_ledger ${where} ORDER BY created_at DESC`, params);
    return res.rows.map(mapLedger);
  }

  public async getSettlements(filter?: { ownerId?: string; venueId?: string }): Promise<SettlementRecord[]> {
    const clauses: string[] = [];
    const params: any[] = [];
    if (filter?.ownerId) {
      params.push(filter.ownerId);
      clauses.push(`owner_id = $${params.length}`);
    }
    if (filter?.venueId) {
      params.push(filter.venueId);
      clauses.push(`venue_id = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.pool.query(`SELECT * FROM settlements ${where} ORDER BY settled_at DESC`, params);
    return res.rows.map(mapSettlement);
  }

  // =========================================================
  // ATOMIC WEBHOOK IDEMPOTENCY & AUDIT LOGS
  // =========================================================
  public async claimAndProcessWebhook(
    eventId: string,
    processor: (ctx: WebhookTxContext) => Promise<void>
  ): Promise<{ alreadyProcessed: boolean }> {
    return this.withTx(async (client) => {
      const claimRes = await client.query(
        `INSERT INTO processed_webhooks (event_id, processed_at)
         VALUES ($1, NOW())
         ON CONFLICT (event_id) DO NOTHING
         RETURNING event_id`,
        [eventId]
      );
      if ((claimRes.rowCount || 0) === 0) {
        return { alreadyProcessed: true };
      }

      const ctx: WebhookTxContext = {
        expireStaleHolds: async () => this.expireStaleHoldsWithClient(client),
        getBookingById: async (id: string) => {
          const r = await client.query(`SELECT * FROM bookings WHERE id = $1 FOR UPDATE`, [id]);
          return r.rows[0] ? mapBooking(r.rows[0]) : undefined;
        },
        findBookingByRazorpayOrderId: async (orderId: string) => {
          const r = await client.query(`SELECT * FROM bookings WHERE razorpay_order_id = $1 FOR UPDATE LIMIT 1`, [
            orderId,
          ]);
          return r.rows[0] ? mapBooking(r.rows[0]) : undefined;
        },
        findBookingByRazorpayPaymentId: async (paymentId: string) => {
          const r = await client.query(`SELECT * FROM bookings WHERE razorpay_payment_id = $1 FOR UPDATE LIMIT 1`, [
            paymentId,
          ]);
          return r.rows[0] ? mapBooking(r.rows[0]) : undefined;
        },
        hasBlockingOverlap: async (booking: Booking) => {
          const r = await client.query(
            `SELECT 1 FROM bookings
             WHERE id <> $1 AND venue_id = $2 AND resource_id = $6 AND booking_date = $3
               AND (status IN ('confirmed', 'completed') OR (status = 'pending_payment' AND (hold_expires_at IS NULL OR hold_expires_at >= NOW())))
               AND start_hour < $5 AND end_hour > $4
             LIMIT 1`,
            [
              booking.id,
              booking.venueId,
              booking.date,
              booking.startHour,
              booking.endHour,
              booking.resourceId || `res_default_${booking.venueId}`,
            ]
          );
          return (r.rowCount || 0) > 0;
        },
        saveBookingUpdates: async (booking: Booking) => this.saveBookingUpdatesWithClient(client, booking),
        finalizeRefundRequest: async (input: FinalizeRefundInput) => this.finalizeRefundRequestWithClient(client, input),
        updateBookingStatus: async (bookingId, status, paymentStatus, actorId, refundDetails) =>
          this.updateBookingStatusWithClient(client, bookingId, status, paymentStatus, actorId, refundDetails),
      };

      await processor(ctx);
      return { alreadyProcessed: false };
    }, true);
  }

  public async recordAdminAudit(entry: Omit<AdminAuditLog, 'id' | 'createdAt'>): Promise<AdminAuditLog> {
    const id = `aud_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const res = await this.pool.query(
      `INSERT INTO admin_audit_logs (id, admin_id, admin_email, action, target_type, target_id, details, ip_address, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW()) RETURNING *`,
      [
        id,
        entry.adminId,
        entry.adminEmail,
        entry.action,
        entry.targetType,
        entry.targetId,
        entry.details,
        entry.ipAddress || null,
      ]
    );
    return mapAuditLog(res.rows[0]);
  }

  public async getAdminAuditLogs(limit: number = 100): Promise<AdminAuditLog[]> {
    const res = await this.pool.query(
      `SELECT * FROM admin_audit_logs ORDER BY created_at DESC LIMIT $1`,
      [limit]
    );
    return res.rows.map(mapAuditLog);
  }

  // =========================================================
  // OWNER SLOT BLOCKING
  // =========================================================
  public async blockSlot(
    venueId: string,
    ownerId: string,
    date: string,
    startHour: number,
    hours: number = 1,
    reason: string = 'Walk-in Cash Booking',
    isAdmin: boolean = false,
    resourceId?: string
  ): Promise<Booking | null> {
    try {
      return await this.withTx(async (client) => {
        await this.expireStaleHoldsWithClient(client);
        const vRes = await client.query(`SELECT * FROM venues WHERE id = $1 FOR SHARE`, [venueId]);
        if ((vRes.rowCount || 0) === 0) return null;
        const venue = mapVenue(vRes.rows[0]);
        if (venue.ownerId !== ownerId && !isAdmin) return null;
        if (!Number.isInteger(startHour) || !Number.isInteger(hours) || hours < 1 || hours > 12) return null;
        if (startHour < venue.openHour || startHour + hours > venue.closeHour) return null;

        const rRes = resourceId
          ? await client.query(
              `SELECT * FROM venue_resources WHERE id = $1 AND venue_id = $2 FOR UPDATE`,
              [resourceId, venueId]
            )
          : await client.query(
              `SELECT * FROM venue_resources
               WHERE venue_id = $1
               ORDER BY (status = 'active' AND is_active = TRUE) DESC, is_default DESC, name ASC
               LIMIT 1
               FOR UPDATE`,
              [venueId]
            );
        if ((rRes.rowCount || 0) === 0) return null;
        const resource = mapResource(rRes.rows[0]);

        const endHour = startHour + hours;
        const existingRes = await client.query(
          `SELECT id FROM bookings
           WHERE venue_id = $1 AND resource_id = $2 AND booking_date = $3
             AND (
               status IN ('confirmed', 'completed')
               OR (status = 'pending_payment' AND (hold_expires_at IS NULL OR hold_expires_at >= NOW()))
             )
             AND start_hour < $5 AND end_hour > $4
           LIMIT 1`,
          [venueId, resource.id, date, startHour, endHour]
        );
        if ((existingRes.rowCount || 0) > 0) return null;

        const booking: Booking = {
          id: `blk_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
          bookingRef: `BLK-${crypto.randomInt(1000, 9999)}`,
          userId: ownerId,
          userEmail: 'owner-blocked@bookmygame.local',
          venueId: venue.id,
          venueName: venue.name,
          venueArea: venue.area,
          resourceId: resource.id,
          resourceName: resource.name,
          sportSlug: resource.sportSlug || venue.sports[0] || 'cricket',
          sportName: resource.sportSlug || venue.sports[0] || 'cricket',
          date,
          startHour,
          endHour,
          hours,
          playerName: reason || 'Walk-in / Cash Booking',
          playerPhone: venue.ownerPhone || '',
          playersCount: 2,
          baseAmount: 0,
          platformCommission: 0,
          amount: 0,
          turfEarnings: 0,
          status: 'confirmed',
          paymentStatus: 'paid',
          paymentMethod: 'pay_at_venue',
          notes: `Blocked by turf owner for: ${reason}`,
          createdAt: new Date().toISOString(),
          isOwnerBlocked: true,
          blockReason: reason,
        };

        return this.insertBookingWithClient(client, booking);
      }, true);
    } catch (err: any) {
      if (err?.code === '23P01' || err?.code === '40001') return null;
      throw err;
    }
  }

  public async unblockSlot(
    venueId: string,
    ownerId: string,
    bookingId: string,
    isAdmin: boolean = false
  ): Promise<boolean> {
    const venue = await this.getVenueById(venueId);
    if (!venue) return false;
    if (venue.ownerId !== ownerId && !isAdmin) return false;
    const res = await this.pool.query(
      `DELETE FROM bookings WHERE id = $1 AND venue_id = $2 AND is_owner_blocked = TRUE`,
      [bookingId, venueId]
    );
    return (res.rowCount || 0) > 0;
  }

  public async getBlockedSlots(
    venueId: string,
    ownerId: string,
    date?: string,
    isAdmin: boolean = false,
    resourceId?: string
  ): Promise<Booking[]> {
    const venue = await this.getVenueById(venueId);
    if (!venue || (venue.ownerId !== ownerId && !isAdmin)) return [];
    const clauses = [`venue_id = $1`, `is_owner_blocked = TRUE`, `status = 'confirmed'`];
    const params: any[] = [venueId];
    if (date) {
      params.push(date);
      clauses.push(`booking_date = $${params.length}`);
    }
    if (resourceId) {
      params.push(resourceId);
      clauses.push(`resource_id = $${params.length}`);
    }
    const res = await this.pool.query(`SELECT * FROM bookings WHERE ${clauses.join(' AND ')}`, params);
    return res.rows.map(mapBooking);
  }

  // =========================================================
  // REVIEWS & BACKUP/RESTORE & JSON MIGRATION
  // =========================================================
  public async getVenueReviews(venueId: string): Promise<Review[]> {
    const res = await this.pool.query(
      `SELECT * FROM reviews WHERE venue_id = $1 ORDER BY created_at DESC`,
      [venueId]
    );
    return res.rows.map(mapReview);
  }

  public async addReview(review: Review): Promise<Review> {
    return this.withTx(async (client) => {
      const ins = await client.query(
        `INSERT INTO reviews (id, venue_id, user_id, author_name, rating, comment, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [review.id, review.venueId, review.userId, review.authorName, review.rating, review.comment, review.createdAt]
      );
      const agg = await client.query(
        `SELECT COALESCE(ROUND(AVG(rating)::numeric, 1), 5.0) AS avg_rating, COUNT(*)::int AS cnt
         FROM reviews WHERE venue_id = $1`,
        [review.venueId]
      );
      const avg = Number(agg.rows[0]?.avg_rating || 5);
      const cnt = Number(agg.rows[0]?.cnt || 0);
      await client.query(`UPDATE venues SET rating = $2, review_count = $3, updated_at = NOW() WHERE id = $1`, [
        review.venueId,
        avg,
        cnt,
      ]);
      return mapReview(ins.rows[0]);
    });
  }

  public async exportBackup(): Promise<any> {
    monitor.recordBackup();
    const [users, venues, resources, bookings, sports, reviews, ledger, settlements, auditLogs, loginLogs, webhooks] =
      await Promise.all([
        this.pool.query(`SELECT id, name, email, phone, phone_verified, avatar_url, role, auth_provider, google_id, email_verified, last_login_at, login_count, created_at FROM users`),
        this.pool.query(`SELECT * FROM venues`),
        this.pool.query(`SELECT * FROM venue_resources`),
        this.pool.query(`SELECT * FROM bookings`),
        this.pool.query(`SELECT * FROM sports`),
        this.pool.query(`SELECT * FROM reviews`),
        this.pool.query(`SELECT * FROM commission_ledger`),
        this.pool.query(`SELECT * FROM settlements`),
        this.pool.query(`SELECT * FROM admin_audit_logs`),
        this.pool.query(`SELECT * FROM login_logs`),
        this.pool.query(`SELECT event_id FROM processed_webhooks`),
      ]);

    return {
      version: '3.0.0-postgres',
      exportedAt: new Date().toISOString(),
      platform: 'Book My Game — Kurnool',
      users: users.rows.map((row) => {
        const { googleId: _gid, ...safe } = mapUser(row);
        return safe;
      }),
      venues: venues.rows.map((row) => {
        const v = mapVenue(row);
        return {
          ...v,
          governmentIdNumber: maskSensitiveIdentifier(v.governmentIdNumber),
          bankAccountNumber: maskSensitiveIdentifier(v.bankAccountNumber),
          bankIfsc: maskSensitiveIdentifier(v.bankIfsc),
          ownershipDocProof: v.ownershipDocProof ? '[REDACTED_DOCUMENT]' : '',
        };
      }),
      resources: resources.rows.map(mapResource),
      bookings: bookings.rows.map((row) => {
        const { guestAccessTokenHash: _gth, guestAccessToken: _gt, ...safe } = mapBooking(row);
        return safe;
      }),
      sports: sports.rows.map(mapSport),
      reviews: reviews.rows.map(mapReview),
      commissionLedger: ledger.rows.map(mapLedger),
      settlements: settlements.rows.map(mapSettlement),
      adminAuditLogs: auditLogs.rows.map((row) => {
        const { ipAddress: _ip, ...safe } = mapAuditLog(row);
        return safe;
      }),
      loginLogs: loginLogs.rows.map((row) => {
        const { ipAddress: _ip, userAgent: _ua, googleId: _gid, ...safe } = mapLoginLog(row);
        return safe;
      }),
      processedWebhooks: webhooks.rows.map((r) => r.event_id),
    };
  }

  public async restoreBackup(imported: any): Promise<boolean> {
    if (!imported || (!Array.isArray(imported.venues) && !Array.isArray(imported.bookings) && !Array.isArray(imported.users))) {
      return false;
    }

    const dummyIds = new Set(['ven_1', 'ven_2', 'ven_3', 'ven_4', 'ven_5']);

    await this.withTx(async (client) => {
      if (Array.isArray(imported.users)) {
        for (const u of imported.users) {
          if (!u?.id || !u?.email) continue;
          await client.query(
            `INSERT INTO users (id, name, email, phone, phone_verified, avatar_url, role, auth_provider, google_id, email_verified, last_login_at, login_count, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
             ON CONFLICT (id) DO NOTHING`,
            [
              u.id,
              u.name || u.email,
              u.email.trim().toLowerCase(),
              u.phone || '',
              Boolean(u.phoneVerified),
              u.avatarUrl || '',
              ['player', 'owner', 'admin'].includes(u.role) ? u.role : 'player',
              u.authProvider || 'google',
              u.googleId || null,
              u.emailVerified !== false,
              u.lastLoginAt || null,
              u.loginCount || 0,
              u.createdAt || new Date().toISOString(),
            ]
          );
        }
      }

      if (Array.isArray(imported.sports)) {
        for (const s of imported.sports) {
          if (!s?.id || !s?.slug) continue;
          await client.query(
            `INSERT INTO sports (id, name, slug, icon, emoji, is_active) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (slug) DO NOTHING`,
            [s.id, s.name, s.slug, s.icon || 'trophy', s.emoji || '⚽', s.isActive !== false]
          );
        }
      }

      if (Array.isArray(imported.venues)) {
        for (const v of imported.venues) {
          if (!v?.id || dummyIds.has(v.id)) continue;
          await client.query(
            `INSERT INTO venues (
              id, owner_id, name, slug, city, area, address, description,
              price_per_hour, weekend_price_per_hour, with_lights_price_per_hour, weekend_with_lights_price_per_hour,
              open_hour, close_hour,
              is_indoor, is_featured, is_active, amenities, images, sports,
              rating, review_count, cancellation_policy, lat, lng,
              owner_full_name, owner_phone, owner_alt_phone, government_id_type,
              government_id_number, ownership_doc_proof, is_verified, verification_status,
              google_maps_url, pitch_type, owner_upi_id, bank_account_number, bank_ifsc,
              commission_rate, unpaid_commission, commission_threshold, is_commission_blocked, created_at
            ) VALUES (
              $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19::jsonb,$20::jsonb,
              $21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43
            ) ON CONFLICT (id) DO NOTHING`,
            [
              v.id,
              v.ownerId,
              v.name,
              v.slug,
              v.city || 'Kurnool',
              v.area || 'Kurnool',
              v.address || 'Kurnool',
              v.description || '',
              v.pricePerHour || 800,
              v.weekendPricePerHour ?? null,
              v.withLightsPricePerHour ?? null,
              v.weekendWithLightsPricePerHour ?? null,
              v.openHour ?? 6,
              v.closeHour ?? 23,
              Boolean(v.isIndoor),
              Boolean(v.isFeatured),
              Boolean(v.isActive),
              JSON.stringify(v.amenities || []),
              JSON.stringify(v.images || []),
              JSON.stringify(v.sports || []),
              v.rating ?? 5,
              v.reviewCount ?? 0,
              v.cancellationPolicy || 'Free cancellation up to 2 hours before slot.',
              v.lat ?? null,
              v.lng ?? null,
              v.ownerFullName || null,
              v.ownerPhone || null,
              v.ownerAltPhone || null,
              v.governmentIdType || null,
              v.governmentIdNumber || null,
              v.ownershipDocProof || null,
              Boolean(v.isVerified),
              v.verificationStatus || 'pending',
              v.googleMapsUrl || null,
              v.pitchType || null,
              v.ownerUpiId || null,
              v.bankAccountNumber || null,
              v.bankIfsc || null,
              v.commissionRate ?? 0.05,
              v.unpaidCommission ?? 0,
              v.commissionThreshold ?? 300,
              Boolean(v.isCommissionBlocked),
              v.createdAt || new Date().toISOString(),
            ]
          );
          await client.query(
            `INSERT INTO venue_resources (id, venue_id, name, sport_slug, price_per_hour, weekend_price_per_hour, is_active, status, is_default, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,TRUE,'active',TRUE,$7)
             ON CONFLICT (id) DO NOTHING`,
            [
              `res_default_${v.id}`,
              v.id,
              'Main Court / Turf',
              v.sports?.[0] || null,
              v.pricePerHour,
              v.weekendPricePerHour ?? null,
              v.createdAt || new Date().toISOString(),
            ]
          );
        }
      }

      if (Array.isArray(imported.resources)) {
        for (const r of imported.resources) {
          if (!r?.id || !r?.venueId || dummyIds.has(r.venueId)) continue;
          await this.upsertResourceWithClient(client, r);
        }
      }

      if (Array.isArray(imported.bookings)) {
        for (const b of imported.bookings) {
          if (!b?.id || dummyIds.has(b.venueId)) continue;
          await client.query(
            `INSERT INTO bookings (
              id, booking_ref, user_id, user_email, venue_id, venue_name, venue_area,
              sport_slug, sport_name, booking_date, start_hour, end_hour, hours,
              player_name, player_phone, players_count, base_amount, platform_commission,
              amount, turf_earnings, status, payment_status, payment_method,
              hold_expires_at, utr_reference, razorpay_order_id, razorpay_payment_id,
              razorpay_refund_id, refund_status, refund_amount, refunded_at,
              commission_reversed, paid_at, cancelled_at, notes,
              venue_owner_upi_id, commission_settled, is_owner_blocked, block_reason,
              owner_whatsapp_alert_url, created_at, resource_id, resource_name
            ) VALUES (
              $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
              $21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43
            ) ON CONFLICT (id) DO NOTHING`,
            [
              b.id,
              b.bookingRef,
              b.userId,
              b.userEmail,
              b.venueId,
              b.venueName || '',
              b.venueArea || '',
              b.sportSlug || 'cricket',
              b.sportName || 'Cricket',
              b.date,
              b.startHour,
              b.endHour,
              b.hours,
              b.playerName || 'Player',
              b.playerPhone || '',
              b.playersCount || 2,
              b.baseAmount ?? 0,
              b.platformCommission ?? 0,
              b.amount ?? 0,
              b.turfEarnings ?? b.baseAmount ?? 0,
              b.status || 'confirmed',
              b.paymentStatus || 'unpaid',
              b.paymentMethod || 'pay_at_venue',
              b.holdExpiresAt || null,
              b.utrReference || null,
              b.razorpayOrderId || null,
              b.razorpayPaymentId || null,
              b.razorpayRefundId || null,
              b.refundStatus || 'none',
              b.refundAmount ?? null,
              b.refundedAt || null,
              b.commissionReversed ?? 0,
              b.paidAt || null,
              b.cancelledAt || null,
              b.notes || null,
              b.venueOwnerUpiId || null,
              Boolean(b.commissionSettled),
              Boolean(b.isOwnerBlocked),
              b.blockReason || null,
              b.ownerWhatsAppAlertUrl || null,
              b.createdAt || new Date().toISOString(),
              b.resourceId || `res_default_${b.venueId}`,
              b.resourceName || 'Main Court / Turf',
            ]
          );
        }
      }

      if (Array.isArray(imported.reviews)) {
        for (const r of imported.reviews) {
          if (!r?.id || dummyIds.has(r.venueId)) continue;
          await client.query(
            `INSERT INTO reviews (id, venue_id, user_id, author_name, rating, comment, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
            [r.id, r.venueId, r.userId, r.authorName, r.rating, r.comment, r.createdAt || new Date().toISOString()]
          );
        }
      }

      if (Array.isArray(imported.commissionLedger)) {
        for (const c of imported.commissionLedger) {
          if (!c?.id) continue;
          await client.query(
            `INSERT INTO commission_ledger (id, venue_id, venue_name, owner_id, booking_id, booking_ref, type, gross_amount, turf_earnings, commission_rate, commission_amount, status, reference, actor_id, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT (id) DO NOTHING`,
            [
              c.id,
              c.venueId,
              c.venueName || '',
              c.ownerId,
              c.bookingId || null,
              c.bookingRef || null,
              c.type,
              c.grossAmount,
              c.turfEarnings,
              c.commissionRate,
              c.commissionAmount,
              c.status,
              c.reference || null,
              c.actorId || null,
              c.createdAt || new Date().toISOString(),
            ]
          );
        }
      }

      if (Array.isArray(imported.settlements)) {
        for (const s of imported.settlements) {
          if (!s?.id) continue;
          await client.query(
            `INSERT INTO settlements (id, venue_id, venue_name, owner_id, amount, reference, status, settled_by, settled_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
            [
              s.id,
              s.venueId,
              s.venueName || '',
              s.ownerId,
              s.amount,
              s.reference,
              s.status || 'completed',
              s.settledBy || 'admin',
              s.settledAt || new Date().toISOString(),
            ]
          );
        }
      }

      if (Array.isArray(imported.loginLogs)) {
        for (const l of imported.loginLogs) {
          if (!l?.id) continue;
          await client.query(
            `INSERT INTO login_logs (id, user_id, email, phone, role, google_id, verified_by_google, verified_by_phone_otp, logged_in_at, ip_address, user_agent)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
            [
              l.id,
              l.userId,
              l.email,
              l.phone || '',
              l.role,
              l.googleId || null,
              Boolean(l.verifiedByGoogle),
              Boolean(l.verifiedByPhoneOtp),
              l.loggedInAt || new Date().toISOString(),
              l.ipAddress || null,
              l.userAgent || null,
            ]
          );
        }
      }

      if (Array.isArray(imported.adminAuditLogs)) {
        for (const a of imported.adminAuditLogs) {
          if (!a?.id) continue;
          await client.query(
            `INSERT INTO admin_audit_logs (id, admin_id, admin_email, action, target_type, target_id, details, ip_address, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
            [
              a.id,
              a.adminId,
              a.adminEmail,
              a.action,
              a.targetType,
              a.targetId,
              a.details,
              a.ipAddress || null,
              a.createdAt || new Date().toISOString(),
            ]
          );
        }
      }

      if (Array.isArray(imported.processedWebhooks)) {
        for (const ev of imported.processedWebhooks) {
          if (typeof ev !== 'string') continue;
          await client.query(
            `INSERT INTO processed_webhooks (event_id, processed_at) VALUES ($1, NOW()) ON CONFLICT (event_id) DO NOTHING`,
            [ev]
          );
        }
      }
    });

    monitor.recordBackup();
    return true;
  }

  public async exportEncryptedRecoveryBackup(passphrase?: string): Promise<EncryptedRecoveryEnvelope> {
    monitor.recordBackup();
    const [users, venues, resources, bookings, sports, reviews, ledger, settlements, auditLogs, manualRefundAudits, loginLogs, webhooks, revoked] =
      await Promise.all([
        this.pool.query(`SELECT * FROM users`),
        this.pool.query(`SELECT * FROM venues`),
        this.pool.query(`SELECT * FROM venue_resources`),
        this.pool.query(`SELECT * FROM bookings`),
        this.pool.query(`SELECT * FROM sports`),
        this.pool.query(`SELECT * FROM reviews`),
        this.pool.query(`SELECT * FROM commission_ledger`),
        this.pool.query(`SELECT * FROM settlements`),
        this.pool.query(`SELECT * FROM admin_audit_logs`),
        this.pool.query(`SELECT * FROM manual_refund_audits ORDER BY confirmed_at DESC`),
        this.pool.query(`SELECT * FROM login_logs`),
        this.pool.query(`SELECT event_id FROM processed_webhooks`),
        this.pool.query(`SELECT jti, expires_at FROM revoked_tokens WHERE expires_at >= NOW()`),
      ]);

    const revokedTokens: Record<string, number> = {};
    for (const r of revoked.rows) {
      revokedTokens[r.jti] = new Date(r.expires_at).getTime();
    }

    const fullPayload = {
      version: '3.0.0-full-recovery-postgres',
      exportedAt: new Date().toISOString(),
      platform: 'Book My Game — Kurnool',
      users: users.rows.map(mapUser),
      venues: venues.rows.map(mapVenue),
      resources: resources.rows.map(mapResource),
      bookings: bookings.rows.map(mapBooking),
      sports: sports.rows.map(mapSport),
      reviews: reviews.rows.map(mapReview),
      commissionLedger: ledger.rows.map(mapLedger),
      settlements: settlements.rows.map(mapSettlement),
      adminAuditLogs: auditLogs.rows.map(mapAuditLog),
      manualRefundAudits: manualRefundAudits.rows.map(mapManualRefundAudit),
      loginLogs: loginLogs.rows.map(mapLoginLog),
      processedWebhooks: webhooks.rows.map((r) => r.event_id),
      revokedTokens,
    };

    return encryptRecoveryPayload(fullPayload, passphrase);
  }

  public async restoreEncryptedRecoveryBackup(
    envelope: EncryptedRecoveryEnvelope,
    passphrase?: string
  ): Promise<boolean> {
    const recovered = decryptRecoveryPayload<any>(envelope, passphrase);
    if (!recovered || !Array.isArray(recovered.users) || !Array.isArray(recovered.venues) || !Array.isArray(recovered.bookings)) {
      return false;
    }

    await this.withTx(async (client) => {
      for (const u of recovered.users) {
        if (!u?.id || !u?.email) continue;
        await client.query(
          `INSERT INTO users (id, name, email, phone, phone_verified, avatar_url, role, auth_provider, google_id, email_verified, token_valid_after, last_login_at, login_count, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
           ON CONFLICT (id) DO UPDATE SET
             name=EXCLUDED.name, role=EXCLUDED.role, google_id=EXCLUDED.google_id, token_valid_after=EXCLUDED.token_valid_after`,
          [
            u.id,
            u.name,
            u.email.trim().toLowerCase(),
            u.phone || '',
            Boolean(u.phoneVerified),
            u.avatarUrl || '',
            u.role,
            u.authProvider || 'google',
            u.googleId || null,
            u.emailVerified !== false,
            u.tokenValidAfter ?? null,
            u.lastLoginAt || null,
            u.loginCount || 0,
            u.createdAt || new Date().toISOString(),
          ]
        );
      }

      if (Array.isArray(recovered.sports)) {
        for (const s of recovered.sports) {
          if (!s?.id || !s?.slug) continue;
          await client.query(
            `INSERT INTO sports (id, name, slug, icon, emoji, is_active) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (slug) DO NOTHING`,
            [s.id, s.name, s.slug, s.icon || 'trophy', s.emoji || '⚽', s.isActive !== false]
          );
        }
      }

      for (const v of recovered.venues) {
        if (!v?.id) continue;
        await client.query(
          `INSERT INTO venues (
            id, owner_id, name, slug, city, area, address, description,
            price_per_hour, weekend_price_per_hour, with_lights_price_per_hour, weekend_with_lights_price_per_hour,
            open_hour, close_hour,
            is_indoor, is_featured, is_active, amenities, images, sports,
            rating, review_count, cancellation_policy, lat, lng,
            owner_full_name, owner_phone, owner_alt_phone, government_id_type,
            government_id_number, ownership_doc_proof, is_verified, verification_status,
            google_maps_url, pitch_type, owner_upi_id, bank_account_number, bank_ifsc,
            commission_rate, unpaid_commission, commission_threshold, is_commission_blocked, created_at
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19::jsonb,$20::jsonb,
            $21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43
          ) ON CONFLICT (id) DO UPDATE SET
            government_id_number=EXCLUDED.government_id_number,
            bank_account_number=EXCLUDED.bank_account_number,
            bank_ifsc=EXCLUDED.bank_ifsc,
            unpaid_commission=EXCLUDED.unpaid_commission,
            is_verified=EXCLUDED.is_verified,
            verification_status=EXCLUDED.verification_status,
            is_active=EXCLUDED.is_active`,
          [
            v.id,
            v.ownerId,
            v.name,
            v.slug,
            v.city || 'Kurnool',
            v.area,
            v.address,
            v.description || '',
            v.pricePerHour,
            v.weekendPricePerHour ?? null,
            v.withLightsPricePerHour ?? null,
            v.weekendWithLightsPricePerHour ?? null,
            v.openHour,
            v.closeHour,
            Boolean(v.isIndoor),
            Boolean(v.isFeatured),
            Boolean(v.isActive),
            JSON.stringify(v.amenities || []),
            JSON.stringify(v.images || []),
            JSON.stringify(v.sports || []),
            v.rating ?? 5,
            v.reviewCount ?? 0,
            v.cancellationPolicy || '',
            v.lat ?? null,
            v.lng ?? null,
            v.ownerFullName || null,
            v.ownerPhone || null,
            v.ownerAltPhone || null,
            v.governmentIdType || null,
            v.governmentIdNumber || null,
            v.ownershipDocProof || null,
            Boolean(v.isVerified),
            v.verificationStatus || 'pending',
            v.googleMapsUrl || null,
            v.pitchType || null,
            v.ownerUpiId || null,
            v.bankAccountNumber || null,
            v.bankIfsc || null,
            v.commissionRate ?? 0.05,
            v.unpaidCommission ?? 0,
            v.commissionThreshold ?? 300,
            Boolean(v.isCommissionBlocked),
            v.createdAt || new Date().toISOString(),
          ]
        );
        await client.query(
          `INSERT INTO venue_resources (id, venue_id, name, sport_slug, price_per_hour, weekend_price_per_hour, is_active, status, is_default, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,TRUE,'active',TRUE,$7)
           ON CONFLICT (id) DO NOTHING`,
          [
            `res_default_${v.id}`,
            v.id,
            'Main Court / Turf',
            v.sports?.[0] || null,
            v.pricePerHour,
            v.weekendPricePerHour ?? null,
            v.createdAt || new Date().toISOString(),
          ]
        );
      }

      if (Array.isArray(recovered.resources)) {
        for (const r of recovered.resources) {
          if (!r?.id || !r?.venueId) continue;
          await this.upsertResourceWithClient(client, r);
        }
      }

      for (const b of recovered.bookings) {
        if (!b?.id) continue;
        const exists = await client.query(`SELECT 1 FROM bookings WHERE id = $1`, [b.id]);
        if ((exists.rowCount || 0) === 0) {
          await this.insertBookingWithClient(client, {
            ...b,
            resourceId: b.resourceId || `res_default_${b.venueId}`,
            resourceName: b.resourceName || 'Main Court / Turf',
          });
        }
      }

      if (recovered.revokedTokens && typeof recovered.revokedTokens === 'object') {
        for (const [jti, expMs] of Object.entries(recovered.revokedTokens)) {
          if (typeof expMs === 'number' && expMs > Date.now()) {
            await client.query(
              `INSERT INTO revoked_tokens (jti, expires_at) VALUES ($1, $2) ON CONFLICT (jti) DO UPDATE SET expires_at = EXCLUDED.expires_at`,
              [jti, new Date(expMs)]
            );
          }
        }
      }

      if (Array.isArray(recovered.processedWebhooks)) {
        for (const ev of recovered.processedWebhooks) {
          if (typeof ev === 'string') {
            await client.query(
              `INSERT INTO processed_webhooks (event_id, processed_at) VALUES ($1, NOW()) ON CONFLICT (event_id) DO NOTHING`,
              [ev]
            );
          }
        }
      }

      if (Array.isArray(recovered.manualRefundAudits)) {
        for (const a of recovered.manualRefundAudits) {
          if (!a?.id || !a?.bookingId) continue;
          await client.query(
            `INSERT INTO manual_refund_audits (
              id, booking_id, refund_request_id, refund_amount, payment_method,
              reference, confirmed_by, confirmed_at, previous_refund_status, resulting_refund_status
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
            ON CONFLICT (id) DO NOTHING`,
            [
              a.id,
              a.bookingId,
              a.refundRequestId,
              a.refundAmount,
              a.paymentMethod,
              a.reference,
              a.confirmedBy,
              a.confirmedAt || new Date().toISOString(),
              a.previousRefundStatus,
              a.resultingRefundStatus,
            ]
          );
        }
      }
    });

    monitor.recordBackup();
    return true;
  }
}
