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
}

export interface SlotAvailability {
  hour: number;
  timeString: string;
  price: number;
  isBooked: boolean;
  isPast: boolean;
  isPendingHold?: boolean;
}

export type BookingStatus = 'pending_payment' | 'confirmed' | 'completed' | 'cancelled' | 'expired';
export type PaymentStatus = 'unpaid' | 'pending_verification' | 'paid' | 'failed' | 'refunded';
export type PaymentMethod = 'pay_at_venue' | 'upi' | 'razorpay';

export interface Booking {
  id: string;
  bookingRef: string; // e.g. "BMG-984210"
  userId: string;
  userEmail: string;
  venueId: string;
  venueName: string;
  venueArea: string;
  sportSlug: string;
  sportName: string;
  date: string; // YYYY-MM-DD (IST)
  startHour: number;
  endHour: number;
  hours: number;
  playerName: string;
  playerPhone: string;
  playersCount: number;
  baseAmount?: number; // Turf owner's base rate (e.g. ₹1,000)
  platformCommission?: number; // 5% platform fee added on top (e.g. ₹50)
  amount: number; // Total customer pays (e.g. ₹1,050)
  turfEarnings?: number; // Turf owner receives full base rate (e.g. ₹1,000)
  status: BookingStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  holdExpiresAt?: string; // ISO expiration for unpaid online holds
  utrReference?: string; // Player-submitted UPI UTR reference (requires confirmation)
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  refundStatus?: 'none' | 'refund_initiated' | 'refunded';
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
