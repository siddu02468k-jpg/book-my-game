export interface User {
  id: string;
  name: string;
  email: string;
  passwordHash?: string;
  phone?: string;
  phoneVerified?: boolean;
  avatarUrl?: string;
  role: 'player' | 'owner' | 'admin';
  isAdmin?: boolean;
  authProvider?: 'local' | 'google';
  googleId?: string;
  emailVerified?: boolean;
  tokenValidAfter?: number; // Epoch ms; tokens issued before this are revoked
  lastLoginAt?: string;
  loginCount?: number;
  createdAt: string;
}

export interface LoginRecord {
  id: string;
  userId: string;
  email: string;
  phone: string;
  role: 'player' | 'owner' | 'admin';
  googleId?: string;
  verifiedByGoogle: boolean;
  verifiedByPhoneOtp: boolean;
  loggedInAt: string;
  ipAddress?: string;
  userAgent?: string;
}

export interface Sport {
  id: string;
  name: string;
  slug: string;
  icon: string;
  emoji: string;
  isActive: boolean;
}

export type ResourceStatus = 'active' | 'disabled' | 'maintenance';

export interface MaintenanceWindow {
  id: string;
  date: string; // YYYY-MM-DD (IST)
  startHour: number;
  endHour: number;
  reason?: string;
  createdAt: string;
}

export interface VenueResource {
  id: string;
  venueId: string;
  name: string;
  sportSlug?: string;
  pricePerHour: number;
  weekendPricePerHour?: number;
  withLightsPricePerHour?: number;
  weekendWithLightsPricePerHour?: number;
  isActive: boolean;
  status: ResourceStatus;
  maintenanceReason?: string;
  maintenanceWindows?: MaintenanceWindow[];
  isDefault?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface Venue {
  id: string;
  ownerId: string;
  name: string;
  slug: string;
  city: string;
  area: string;
  address: string;
  description: string;
  pricePerHour: number;
  weekendPricePerHour?: number;
  withLightsPricePerHour?: number;
  weekendWithLightsPricePerHour?: number;
  openHour: number; // 0-23 (e.g. 6 = 6 AM)
  closeHour: number; // 1-24 (e.g. 23 = 11 PM)
  isIndoor: boolean;
  isFeatured: boolean;
  isActive: boolean;
  amenities: string[];
  images: string[];
  sports: string[]; // sport slugs, e.g. ['badminton', 'cricket']
  rating: number;
  reviewCount: number;
  cancellationPolicy: string;
  lat?: number;
  lng?: number;
  createdAt: string;
  updatedAt?: string;

  // Real Owner Identity & Verification Details
  ownerFullName?: string;
  ownerPhone?: string;
  ownerAltPhone?: string;
  governmentIdType?: string;
  governmentIdNumber?: string;
  ownershipDocProof?: string;
  isVerified?: boolean;
  verificationStatus?: 'verified' | 'pending' | 'under_review' | 'rejected';
  googleMapsUrl?: string;
  pitchType?: string;

  // Direct Payment & 5% Commission Auto-Lock
  ownerUpiId?: string;
  bankAccountNumber?: string;
  bankIfsc?: string;
  commissionRate?: number; // default 0.05 (5%)
  unpaidCommission?: number; // accumulated unpaid 5% commission
  commissionThreshold?: number; // credit limit before auto-lock (e.g. 300 starter, 1000 graduated)
  isCommissionBlocked?: boolean;
  resources?: VenueResource[];
}

export interface SlotAvailability {
  hour: number;
  timeString: string;
  price: number;
  withoutLightsPrice?: number;
  withLightsPrice?: number;
  isBooked: boolean;
  isPast: boolean;
  isPendingHold?: boolean;
  isMaintenance?: boolean;
  isDisabled?: boolean;
  resourceId?: string;
}

export type BookingStatus = 'pending_payment' | 'confirmed' | 'completed' | 'cancelled' | 'expired';
export type PaymentStatus = 'unpaid' | 'pending_verification' | 'paid' | 'failed' | 'refunded';
export type PaymentMethod = 'pay_at_venue' | 'upi' | 'razorpay';

export type RefundRequestStatus =
  | 'reserved'
  | 'pending'
  | 'manual_pending'
  | 'processed'
  | 'failed'
  | 'timeout_unknown';

export interface RefundRequestRecord {
  requestId: string;
  idempotencyKey?: string;
  amount: number;
  status: RefundRequestStatus;
  razorpayRefundId?: string;
  actorId?: string;
  confirmedBy?: string;
  confirmedAt?: string;
  confirmedAmount?: number;
  reference?: string;
  createdAt: string;
  updatedAt: string;
  error?: string;
}

export interface Booking {
  id: string;
  bookingRef: string; // e.g. "BMG-984210"
  userId: string;
  userEmail: string;
  venueId: string;
  venueName: string;
  venueArea: string;
  resourceId: string;
  resourceName?: string;
  sportSlug: string;
  sportName: string;
  date: string; // YYYY-MM-DD (IST)
  startHour: number;
  endHour: number;
  hours: number;
  playerName: string;
  playerPhone: string;
  playersCount: number;
  withLights?: boolean;
  baseAmount?: number; // Turf owner's base rate (e.g. ₹1,000)
  platformCommission?: number; // 5% platform fee added on top (e.g. ₹50)
  amount: number; // Total customer pays (e.g. ₹1,050)
  turfEarnings?: number; // Turf owner receives full base rate (e.g. ₹1,000)
  status: BookingStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  holdExpiresAt?: string; // ISO expiration for unpaid online holds
  utrReference?: string; // Player-submitted UPI UTR reference (requires confirmation)
  guestAccessTokenHash?: string; // SHA-256 hash of 256-bit random access token for guest bookings
  guestAccessToken?: string; // Returned once at booking creation; never persisted in plaintext
  razorpayOrderId?: string;
  razorpayOrderAmountPaise?: number;
  razorpayCurrency?: string;
  razorpayPaymentId?: string;
  razorpayRefundId?: string;
  processedRefundIds?: string[];
  refundStatus?: 'none' | 'manual_refund_required' | 'refund_initiated' | 'refunded' | 'refund_failed';
  requestedRefundAmount?: number;
  pendingRefundAmount?: number;
  failedRefundAmount?: number;
  refundRequests?: RefundRequestRecord[];
  refundAmount?: number;
  refundedAt?: string;
  manualRefundConfirmedBy?: string;
  manualRefundConfirmedAt?: string;
  commissionReversed?: number;
  requiresAdminResolution?: boolean;
  resolutionNote?: string;
  paidAt?: string;
  cancelledAt?: string;
  notes?: string;
  createdAt: string;
  venueOwnerUpiId?: string;
  commissionSettled?: boolean;
  isOwnerBlocked?: boolean;
  blockReason?: string;
  ownerWhatsAppAlertUrl?: string;
}

export interface CommissionLedgerEntry {
  id: string;
  venueId: string;
  venueName: string;
  ownerId: string;
  bookingId?: string;
  bookingRef?: string;
  type: 'accrual' | 'reversal' | 'settlement';
  grossAmount: number;
  turfEarnings: number;
  commissionRate: number;
  commissionAmount: number; // positive for accrual, negative for reversal/settlement
  status: 'accrued' | 'reversed' | 'settled';
  reference?: string;
  actorId?: string;
  createdAt: string;
}

export interface SettlementRecord {
  id: string;
  venueId: string;
  venueName: string;
  ownerId: string;
  amount: number;
  reference: string;
  status: 'completed' | 'recorded';
  settledBy: string;
  settledAt: string;
}

export interface AdminAuditLog {
  id: string;
  adminId: string;
  adminEmail: string;
  action: string;
  targetType: 'venue' | 'booking' | 'user' | 'sport' | 'settlement' | 'backup';
  targetId: string;
  details: string;
  ipAddress?: string;
  createdAt: string;
}

export interface ManualRefundAuditRecord {
  id: string;
  bookingId: string;
  refundRequestId: string;
  refundAmount: number;
  paymentMethod: PaymentMethod;
  reference: string;
  confirmedBy: string;
  confirmedAt: string;
  previousRefundStatus: NonNullable<Booking['refundStatus']>;
  resultingRefundStatus: NonNullable<Booking['refundStatus']>;
}

export interface Review {
  id: string;
  venueId: string;
  userId: string;
  authorName: string;
  rating: number;
  comment: string;
  createdAt: string;
}

export interface AuthResponse {
  user: {
    id: string;
    name: string;
    email: string;
    phone?: string;
    role: string;
  };
  token: string;
}
