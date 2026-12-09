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
  RefundRequestRecord,
} from '../types';
import { EncryptedRecoveryEnvelope } from '../utils/backupCrypto';

export interface DbCounts {
  venues: number;
  resources?: number;
  bookings: number;
  users: number;
  sports: number;
  backendType: 'postgres' | 'json';
}

export interface RefundTransitionDetails {
  refundStatus?: Booking['refundStatus'];
  razorpayRefundId?: string;
  refundIdToRecord?: string;
  refundAmount?: number;
  refundedAt?: string;
  commissionReverseRatio?: number;
  requiresAdminResolution?: boolean;
  resolutionNote?: string;
}

export interface ReserveRefundInput {
  bookingId: string;
  actorId: string;
  requestedAmount?: number;
  idempotencyKey?: string;
  targetBookingStatus?: Booking['status'];
}

export type ReserveRefundResult =
  | {
      ok: true;
      idempotentReplay: boolean;
      booking: Booking;
      refundRequest: RefundRequestRecord;
      isFullRefundAfterApply: boolean;
    }
  | {
      ok: false;
      status: number;
      error: string;
      booking?: Booking;
    };

export interface FinalizeRefundInput {
  bookingId: string;
  requestId?: string;
  refundRequestIdNote?: string;
  razorpayRefundId?: string;
  confirmedAmount?: number;
  outcome: 'pending' | 'processed' | 'failed' | 'timeout_unknown' | 'manual_required' | 'discrepancy_held';
  actorId?: string;
  targetBookingStatus?: Booking['status'];
  error?: string;
  resolutionNote?: string;
}

export interface ConfirmManualRefundInput {
  bookingId: string;
  actorId: string;
  requestId?: string;
  amount?: number;
  reference: string;
  targetBookingStatus?: Booking['status'];
}

export type ConfirmManualRefundResult =
  | {
      ok: true;
      status: 200;
      booking: Booking;
      confirmedRequest: RefundRequestRecord;
      auditRecord: ManualRefundAuditRecord;
      message: string;
    }
  | {
      ok: false;
      status: number;
      error: string;
      booking?: Booking;
    };

export interface WebhookTxContext {
  expireStaleHolds(): Promise<number>;
  getBookingById(id: string): Promise<Booking | undefined>;
  findBookingByRazorpayOrderId(orderId: string): Promise<Booking | undefined>;
  findBookingByRazorpayPaymentId(paymentId: string): Promise<Booking | undefined>;
  hasBlockingOverlap(booking: Booking): Promise<boolean>;
  saveBookingUpdates(booking: Booking): Promise<Booking>;
  finalizeRefundRequest(input: FinalizeRefundInput): Promise<Booking | null>;
  updateBookingStatus(
    bookingId: string,
    status: Booking['status'],
    paymentStatus?: Booking['paymentStatus'],
    actorId?: string,
    refundDetails?: RefundTransitionDetails
  ): Promise<Booking | null>;
}

export interface IBookMyGameStore {
  readonly backendType: 'postgres' | 'json';
  init(): Promise<void>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
  getCounts(): Promise<DbCounts>;

  // Auth / Revocation & Users
  revokeToken(jti: string, expiresAtMs: number): Promise<void>;
  isTokenRevoked(jti: string): Promise<boolean>;
  findUserByEmail(email: string): Promise<User | undefined>;
  findUserById(id: string): Promise<User | undefined>;
  createUser(user: User): Promise<User>;
  updateUser(user: User): Promise<User>;
  updateUserRole(userId: string, role: 'player' | 'owner' | 'admin', revokePriorTokens?: boolean): Promise<User | null>;
  recordLoginEvent(record: LoginRecord): Promise<LoginRecord>;
  getUserLoginHistory(userId: string): Promise<LoginRecord[]>;
  getAllUsers(): Promise<User[]>;
  getAllLoginLogsForAdmin(limit?: number): Promise<LoginRecord[]>;

  // Sports
  getSports(): Promise<Sport[]>;
  getAllSportsForAdmin(): Promise<Sport[]>;
  toggleSportActive(sportId: string): Promise<Sport | null>;

  // Venues
  getVenues(filter?: { sport?: string; area?: string; search?: string; sort?: string }): Promise<Venue[]>;
  getVenueBySlug(slug: string): Promise<Venue | undefined>;
  getVenueById(id: string): Promise<Venue | undefined>;
  getOwnerVenues(ownerId: string): Promise<Venue[]>;
  getAllVenuesForAdmin(): Promise<Venue[]>;
  setVenueVerification(venueId: string, status: 'verified' | 'under_review' | 'rejected'): Promise<Venue | null>;
  createVenue(venue: Venue): Promise<Venue>;
  updateVenue(venueId: string, ownerId: string, isAdmin: boolean, updates: Partial<Venue>): Promise<Venue | null>;
  toggleVenueActive(venueId: string, ownerId: string, isAdmin?: boolean): Promise<Venue | null>;
  toggleVenueActiveByAdmin(venueId: string): Promise<Venue | null>;
  toggleVenueFeaturedByAdmin(venueId: string): Promise<Venue | null>;
  deleteVenueByAdmin(venueId: string): Promise<boolean>;
  deleteVenueByOwner(venueId: string, ownerId: string): Promise<{ ok: boolean; error?: string }>;
  updateVenueUpi(venueId: string, ownerId: string, upiId: string, isAdmin?: boolean): Promise<Venue | null>;

  // Venue Resources (Courts / Nets / Turfs)
  getVenueResources(venueId: string, includeUnavailable?: boolean): Promise<VenueResource[]>;
  getResourceById(resourceId: string): Promise<VenueResource | undefined>;
  createVenueResource(resource: VenueResource): Promise<VenueResource>;
  updateVenueResource(
    resourceId: string,
    venueId: string,
    updates: Partial<VenueResource>
  ): Promise<VenueResource | null>;
  deleteVenueResource(resourceId: string, venueId: string): Promise<{ ok: boolean; error?: string }>;

  // Slots & Bookings
  expireStaleHolds(persist?: boolean): Promise<number>;
  getVenueSlots(venueId: string, date: string, resourceId?: string, withLights?: boolean): Promise<SlotAvailability[]>;
  createBookingAtomic(
    venueId: string,
    bookingBuilder: (venue: Venue, resource: VenueResource) => Booking,
    resourceId?: string,
    sportSlug?: string
  ): Promise<{ ok: true; booking: Booking } | { ok: false; status: number; error: string }>;
  getUserBookings(userId: string): Promise<Booking[]>;
  getOwnerBookings(ownerId: string): Promise<Booking[]>;
  getAllBookingsForAdmin(): Promise<Booking[]>;
  getBookingById(id: string): Promise<Booking | undefined>;
  findBookingByRef(bookingRef: string): Promise<Booking | undefined>;
  findBookingByRazorpayOrderId(orderId: string): Promise<Booking | undefined>;
  findBookingByRazorpayPaymentId(paymentId: string): Promise<Booking | undefined>;
  isUtrAlreadyUsed(utr: string, excludeBookingId?: string): Promise<boolean>;
  saveBookingUpdates(booking: Booking): Promise<Booking>;
  reserveRefundRequest(input: ReserveRefundInput): Promise<ReserveRefundResult>;
  finalizeRefundRequest(input: FinalizeRefundInput): Promise<Booking | null>;
  confirmManualRefund(input: ConfirmManualRefundInput): Promise<ConfirmManualRefundResult>;
  getManualRefundAudits(filter?: { bookingId?: string }): Promise<ManualRefundAuditRecord[]>;
  updateBookingStatus(
    bookingId: string,
    status: Booking['status'],
    paymentStatus?: Booking['paymentStatus'],
    actorId?: string,
    refundDetails?: RefundTransitionDetails
  ): Promise<Booking | null>;

  // Commission & Settlements
  settleCommission(
    venueId: string,
    requestedAmount: number,
    ref: string,
    actorId: string
  ): Promise<
    | { ok: true; venue: Venue; settlement: SettlementRecord; message: string }
    | { ok: false; status: number; error: string }
  >;
  getCommissionLedger(filter?: { ownerId?: string; venueId?: string }): Promise<CommissionLedgerEntry[]>;
  getSettlements(filter?: { ownerId?: string; venueId?: string }): Promise<SettlementRecord[]>;

  // Atomic Transactional Webhook Claiming & Audit Logs
  claimAndProcessWebhook(
    eventId: string,
    processor: (ctx: WebhookTxContext) => Promise<void>
  ): Promise<{ alreadyProcessed: boolean }>;
  recordAdminAudit(entry: Omit<AdminAuditLog, 'id' | 'createdAt'>): Promise<AdminAuditLog>;
  getAdminAuditLogs(limit?: number): Promise<AdminAuditLog[]>;

  // Owner Slot Blocking
  blockSlot(
    venueId: string,
    ownerId: string,
    date: string,
    startHour: number,
    hours?: number,
    reason?: string,
    isAdmin?: boolean,
    resourceId?: string
  ): Promise<Booking | null>;
  unblockSlot(venueId: string, ownerId: string, bookingId: string, isAdmin?: boolean): Promise<boolean>;
  getBlockedSlots(
    venueId: string,
    ownerId: string,
    date?: string,
    isAdmin?: boolean,
    resourceId?: string
  ): Promise<Booking[]>;

  // Reviews & Two-Tier Backup/Recovery (Sanitized Export vs Encrypted Full Recovery)
  getVenueReviews(venueId: string): Promise<Review[]>;
  addReview(review: Review): Promise<Review>;
  exportBackup(): Promise<any>;
  restoreBackup(imported: any): Promise<boolean>;
  exportEncryptedRecoveryBackup(passphrase?: string): Promise<EncryptedRecoveryEnvelope>;
  restoreEncryptedRecoveryBackup(envelope: EncryptedRecoveryEnvelope, passphrase?: string): Promise<boolean>;
}
