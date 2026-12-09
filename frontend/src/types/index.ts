export interface User {
  id: string;
  name: string;
  email: string;
  phone?: string;
  phoneVerified?: boolean;
  role: 'player' | 'owner' | 'admin';
  isAdmin?: boolean;
  avatarUrl?: string;
  authProvider?: 'local' | 'google';
  googleId?: string;
  emailVerified?: boolean;
  lastLoginAt?: string;
  loginCount?: number;
}

export interface SavedAccount {
  id: string;
  name: string;
  email: string;
  phone?: string;
  role: 'player' | 'owner' | 'admin';
  isAdmin?: boolean;
  avatarUrl?: string;
  authProvider: 'local' | 'google';
  emailVerified: boolean;
  lastLogin: string;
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
  withLightsPricePerHour?: number;
  weekendWithLightsPricePerHour?: number;
  openHour: number;
  closeHour: number;
  isIndoor: boolean;
  isFeatured: boolean;
  isActive: boolean;
  amenities: string[];
  images: string[];
  sports: string[];
  rating: number;
  reviewCount: number;
  cancellationPolicy: string;
  lat?: number;
  lng?: number;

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

  // Method 1 Direct Payment & Commission Auto-Lock
  ownerUpiId?: string;
  bankAccountNumber?: string;
  bankIfsc?: string;
  commissionRate?: number;
  unpaidCommission?: number;
  commissionThreshold?: number;
  isCommissionBlocked?: boolean;
  resources?: VenueResource[];
  reviews?: Review[];
}

export type ResourceStatus = 'active' | 'disabled' | 'maintenance';

export interface MaintenanceWindow {
  id: string;
  date: string;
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

export interface Booking {
  id: string;
  bookingRef: string;
  userId: string;
  userEmail: string;
  venueId: string;
  venueName: string;
  venueArea: string;
  resourceId?: string;
  resourceName?: string;
  sportSlug: string;
  sportName: string;
  date: string;
  startHour: number;
  endHour: number;
  hours: number;
  playerName: string;
  playerPhone: string;
  playersCount: number;
  withLights?: boolean;
  baseAmount?: number;
  platformCommission?: number;
  amount: number;
  turfEarnings?: number;
  status: 'pending_payment' | 'confirmed' | 'completed' | 'cancelled' | 'expired';
  paymentStatus: 'unpaid' | 'pending_verification' | 'paid' | 'failed' | 'refunded';
  paymentMethod: 'pay_at_venue' | 'upi' | 'razorpay';
  holdExpiresAt?: string;
  utrReference?: string;
  guestAccessToken?: string;
  razorpayRefundId?: string;
  refundStatus?: string;
  refundAmount?: number;
  refundedAt?: string;
  commissionReversed?: number;
  requiresAdminResolution?: boolean;
  resolutionNote?: string;
  notes?: string;
  createdAt: string;
  venueOwnerUpiId?: string;
  commissionSettled?: boolean;
  isOwnerBlocked?: boolean;
  blockReason?: string;
  ownerWhatsAppAlertUrl?: string;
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

export interface BackendHealth {
  status: 'online' | 'offline' | 'checking';
  platform?: string;
  uptime?: number;
  stats?: {
    venuesCount: number;
    sportsCount: number;
  };
}
