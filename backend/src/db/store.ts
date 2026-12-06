import fs from 'fs';
import path from 'path';
import {
  User,
  Sport,
  Venue,
  Booking,
  Review,
  SlotAvailability,
  LoginRecord,
  CommissionLedgerEntry,
  SettlementRecord,
  AdminAuditLog,
} from '../types';
import { monitor } from '../utils/monitoring';
import { getIstNowParts, istSlotToEpochMs, roundCurrency } from '../utils/validation';

const DATA_FILE = path.join(__dirname, '..', '..', 'data.json');
const TEMP_FILE = `${DATA_FILE}.tmp`;

export const INITIAL_SPORTS: Sport[] = [
  { id: 'sp_1', name: 'Badminton', slug: 'badminton', icon: 'zap', emoji: '🏸', isActive: true },
  { id: 'sp_2', name: 'Cricket Turfs', slug: 'cricket', icon: 'shield', emoji: '🏏', isActive: true },
  { id: 'sp_3', name: 'Football Turf', slug: 'football', icon: 'target', emoji: '⚽', isActive: true },
  { id: 'sp_4', name: 'Swimming Pool', slug: 'swimming', icon: 'waves', emoji: '🏊', isActive: true },
  { id: 'sp_5', name: 'Basketball Court', slug: 'basketball', icon: 'activity', emoji: '🏀', isActive: true },
  { id: 'sp_6', name: 'Tennis Court', slug: 'tennis', icon: 'circle-dot', emoji: '🎾', isActive: true },
  { id: 'sp_7', name: 'Pickleball Turfs', slug: 'pickleball', icon: 'circle-dot', emoji: '🏓', isActive: true },
];

interface DatabaseSchema {
  users: User[];
  loginLogs: LoginRecord[];
  sports: Sport[];
  venues: Venue[];
  bookings: Booking[];
  reviews: Review[];
  commissionLedger: CommissionLedgerEntry[];
  settlements: SettlementRecord[];
  adminAuditLogs: AdminAuditLog[];
  processedWebhooks: string[];
}

class Store {
  private data: DatabaseSchema = {
    users: [],
    loginLogs: [],
    sports: [],
    venues: [],
    bookings: [],
    reviews: [],
    commissionLedger: [],
    settlements: [],
    adminAuditLogs: [],
    processedWebhooks: [],
  };

  private holdSweeperTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.init();
    this.holdSweeperTimer = setInterval(() => {
      this.expireStaleHolds();
    }, 60 * 1000);
    this.holdSweeperTimer.unref();
  }

  private init() {
    try {
      if (fs.existsSync(DATA_FILE)) {
        const raw = fs.readFileSync(DATA_FILE, 'utf-8');
        const parsed = JSON.parse(raw);

        this.data = {
          users: Array.isArray(parsed.users) ? parsed.users : [],
          loginLogs: Array.isArray(parsed.loginLogs) ? parsed.loginLogs : [],
          sports: Array.isArray(parsed.sports) ? parsed.sports : [],
          venues: Array.isArray(parsed.venues) ? parsed.venues : [],
          bookings: Array.isArray(parsed.bookings) ? parsed.bookings : [],
          reviews: Array.isArray(parsed.reviews) ? parsed.reviews : [],
          commissionLedger: Array.isArray(parsed.commissionLedger) ? parsed.commissionLedger : [],
          settlements: Array.isArray(parsed.settlements) ? parsed.settlements : [],
          adminAuditLogs: Array.isArray(parsed.adminAuditLogs) ? parsed.adminAuditLogs : [],
          processedWebhooks: Array.isArray(parsed.processedWebhooks) ? parsed.processedWebhooks : [],
        };

        // Ensure sports list includes Cricket Turfs & Pickleball Turfs
        if (this.data.sports.length === 0) {
          this.data.sports = [...INITIAL_SPORTS];
        } else {
          this.data.sports = this.data.sports.map((sp) =>
            sp.slug === 'cricket' ? { ...sp, name: 'Cricket Turfs' } : sp
          );
          for (const seedSp of INITIAL_SPORTS) {
            if (!this.data.sports.some((sp) => sp.slug === seedSp.slug)) {
              this.data.sports.push({ ...seedSp });
            }
          }
        }

        // Purge legacy dummy venues & normalize commissionRate to 0.05 (5%)
        const dummyIds = new Set(['ven_1', 'ven_2', 'ven_3', 'ven_4', 'ven_5']);
        this.data.venues = this.data.venues
          .filter((v) => !dummyIds.has(v.id))
          .map((v) => ({
            ...v,
            commissionRate: !v.commissionRate || v.commissionRate === 0.09 ? 0.05 : v.commissionRate,
          }));
        this.data.bookings = this.data.bookings.filter((b) => !dummyIds.has(b.venueId));
        this.data.reviews = this.data.reviews.filter((r) => !dummyIds.has(r.venueId));

        this.expireStaleHolds(false);
        this.save();
      } else {
        this.seedInitialData();
        this.save();
      }
    } catch (err) {
      console.error('🚨 [STORE] Failed to load data.json cleanly:', err);
      this.seedInitialData();
    }
  }

  /**
   * Atomic crash-safe JSON persistence (temp write + rename) with daily rotating snapshot.
   */
  private save() {
    try {
      const payload = JSON.stringify(this.data, null, 2);
      fs.writeFileSync(TEMP_FILE, payload, 'utf-8');
      fs.renameSync(TEMP_FILE, DATA_FILE);

      try {
        const backupDir = path.join(__dirname, '..', '..', 'backups');
        if (!fs.existsSync(backupDir)) {
          fs.mkdirSync(backupDir, { recursive: true });
        }
        const todayStr = getIstNowParts().dateStr;
        const backupPath = path.join(backupDir, `data-backup-${todayStr}.json`);
        if (!fs.existsSync(backupPath)) {
          fs.writeFileSync(backupPath, payload, 'utf-8');
          monitor.recordBackup();
        }
      } catch (backupErr) {
        console.warn('Backup warning:', backupErr);
      }
    } catch (err) {
      console.error('🚨 [STORE] Failed to save data.json:', err);
    }
  }

  public getCounts(): { venues: number; bookings: number; users: number; sports: number } {
    return {
      venues: this.data.venues.length,
      bookings: this.data.bookings.length,
      users: this.data.users.length,
      sports: this.data.sports.length,
    };
  }

  private seedInitialData() {
    // Clean zero-dummy-data initial store (no insecure default passwords or sample venues)
    this.data.users = [];
    this.data.loginLogs = [];
    this.data.sports = [...INITIAL_SPORTS];
    this.data.venues = [];
    this.data.bookings = [];
    this.data.reviews = [];
    this.data.commissionLedger = [];
    this.data.settlements = [];
    this.data.adminAuditLogs = [];
    this.data.processedWebhooks = [];
  }

  // =========================================================
  // USERS & LOGIN AUDIT
  // =========================================================
  public findUserByEmail(email: string): User | undefined {
    const clean = email.trim().toLowerCase();
    return this.data.users.find((u) => u.email.trim().toLowerCase() === clean);
  }

  public findUserById(id: string): User | undefined {
    return this.data.users.find((u) => u.id === id);
  }

  public createUser(user: User): User {
    this.data.users.push(user);
    this.save();
    return user;
  }

  public updateUser(user: User): User {
    const idx = this.data.users.findIndex(
      (u) => u.id === user.id || u.email.toLowerCase() === user.email.toLowerCase()
    );
    if (idx >= 0) {
      this.data.users[idx] = { ...this.data.users[idx], ...user };
    } else {
      this.data.users.push(user);
    }
    this.save();
    return user;
  }

  public updateUserRole(userId: string, role: 'player' | 'owner' | 'admin'): User | null {
    const user = this.findUserById(userId);
    if (!user) return null;
    user.role = role;
    this.save();
    return user;
  }

  public recordLoginEvent(record: LoginRecord): LoginRecord {
    this.data.loginLogs.unshift(record);
    if (this.data.loginLogs.length > 500) {
      this.data.loginLogs = this.data.loginLogs.slice(0, 500);
    }
    this.save();
    return record;
  }

  public getUserLoginHistory(userId: string): LoginRecord[] {
    return this.data.loginLogs.filter((l) => l.userId === userId);
  }

  public getAllUsers(): User[] {
    return this.data.users;
  }

  public getAllLoginLogsForAdmin(limit: number = 100): LoginRecord[] {
    return this.data.loginLogs.slice(0, limit);
  }

  // =========================================================
  // SPORTS
  // =========================================================
  public getSports(): Sport[] {
    if (this.data.sports.length === 0) {
      this.data.sports = [...INITIAL_SPORTS];
    }
    return this.data.sports.filter((s) => s.isActive !== false);
  }

  public getAllSportsForAdmin(): Sport[] {
    if (this.data.sports.length === 0) {
      this.data.sports = [...INITIAL_SPORTS];
    }
    return this.data.sports;
  }

  public toggleSportActive(sportId: string): Sport | null {
    const sport = this.data.sports.find((s) => s.id === sportId);
    if (!sport) return null;
    sport.isActive = !sport.isActive;
    this.save();
    return sport;
  }

  // =========================================================
  // VENUES (Strict ownership & admin-controlled verification)
  // =========================================================
  public getVenues(filter?: { sport?: string; area?: string; search?: string; sort?: string }): Venue[] {
    let result = this.data.venues.filter(
      (v) => v.isActive && v.isVerified === true && v.verificationStatus === 'verified' && !v.isCommissionBlocked
    );

    if (filter?.sport && filter.sport !== 'all') {
      result = result.filter((v) => v.sports.includes(filter.sport!.toLowerCase()));
    }

    if (filter?.area && filter.area !== 'all') {
      result = result.filter((v) => v.area.toLowerCase() === filter.area!.toLowerCase());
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

  public getVenueBySlug(slug: string): Venue | undefined {
    return this.data.venues.find(
      (v) => v.slug === slug && v.isActive && v.isVerified === true && v.verificationStatus === 'verified'
    );
  }

  public getVenueById(id: string): Venue | undefined {
    return this.data.venues.find((v) => v.id === id);
  }

  public getOwnerVenues(ownerId: string): Venue[] {
    return this.data.venues.filter((v) => v.ownerId === ownerId);
  }

  public getAllVenuesForAdmin(): Venue[] {
    return this.data.venues;
  }

  public setVenueVerification(
    venueId: string,
    status: 'verified' | 'under_review' | 'rejected'
  ): Venue | null {
    const venue = this.getVenueById(venueId);
    if (!venue) return null;
    venue.verificationStatus = status;
    venue.isVerified = status === 'verified';
    if (status === 'verified' && !venue.isCommissionBlocked) {
      venue.isActive = true;
    } else if (status === 'rejected') {
      venue.isActive = false;
    }
    venue.updatedAt = new Date().toISOString();
    this.save();
    return venue;
  }

  public createVenue(venue: Venue): Venue {
    this.data.venues.push(venue);
    this.save();
    return venue;
  }

  public updateVenue(
    venueId: string,
    ownerId: string,
    isAdmin: boolean,
    updates: Partial<Venue>
  ): Venue | null {
    const venue = this.data.venues.find((v) => v.id === venueId && (v.ownerId === ownerId || isAdmin));
    if (!venue) return null;

    Object.assign(venue, updates, { updatedAt: new Date().toISOString() });
    this.save();
    return venue;
  }

  public toggleVenueActive(venueId: string, ownerId: string, isAdmin: boolean = false): Venue | null {
    const venue = this.data.venues.find((v) => v.id === venueId && (v.ownerId === ownerId || isAdmin));
    if (!venue) return null;
    if (!venue.isActive && (venue.isCommissionBlocked || venue.verificationStatus !== 'verified') && !isAdmin) {
      return null;
    }
    venue.isActive = !venue.isActive;
    venue.updatedAt = new Date().toISOString();
    this.save();
    return venue;
  }

  public toggleVenueActiveByAdmin(venueId: string): Venue | null {
    const venue = this.getVenueById(venueId);
    if (!venue) return null;
    venue.isActive = !venue.isActive;
    venue.updatedAt = new Date().toISOString();
    this.save();
    return venue;
  }

  public toggleVenueFeaturedByAdmin(venueId: string): Venue | null {
    const venue = this.getVenueById(venueId);
    if (!venue) return null;
    venue.isFeatured = !venue.isFeatured;
    venue.updatedAt = new Date().toISOString();
    this.save();
    return venue;
  }

  public deleteVenueByAdmin(venueId: string): boolean {
    const idx = this.data.venues.findIndex((v) => v.id === venueId);
    if (idx === -1) return false;
    this.data.venues.splice(idx, 1);
    this.save();
    return true;
  }

  public deleteVenueByOwner(venueId: string, ownerId: string): { ok: boolean; error?: string } {
    const idx = this.data.venues.findIndex((v) => v.id === venueId && v.ownerId === ownerId);
    if (idx === -1) {
      return { ok: false, error: 'Venue not found or unauthorized.' };
    }
    const activeUpcoming = this.data.bookings.some(
      (b) => b.venueId === venueId && (b.status === 'confirmed' || b.status === 'pending_payment')
    );
    if (activeUpcoming) {
      return {
        ok: false,
        error: 'Cannot delete a facility with active upcoming bookings. Pause or resolve bookings first.',
      };
    }
    this.data.venues.splice(idx, 1);
    this.save();
    return { ok: true };
  }

  public updateVenueUpi(venueId: string, ownerId: string, upiId: string, isAdmin: boolean = false): Venue | null {
    const venue = this.data.venues.find((v) => v.id === venueId && (v.ownerId === ownerId || isAdmin));
    if (!venue) return null;
    venue.ownerUpiId = upiId.trim();
    venue.updatedAt = new Date().toISOString();
    this.save();
    return venue;
  }

  // =========================================================
  // SLOTS & ATOMIC BOOKING ENGINE (IST + Hold Expiration)
  // =========================================================
  public expireStaleHolds(persist: boolean = true): number {
    const nowMs = Date.now();
    let changed = 0;
    for (const b of this.data.bookings) {
      if (b.status === 'pending_payment' && b.holdExpiresAt) {
        const expMs = Date.parse(b.holdExpiresAt);
        if (!Number.isNaN(expMs) && nowMs > expMs) {
          b.status = 'expired';
          if (b.paymentStatus === 'unpaid') {
            b.paymentStatus = 'failed';
          }
          changed++;
        }
      }
    }
    if (changed > 0 && persist) {
      this.save();
    }
    return changed;
  }

  private isBlockingBooking(b: Booking, date: string): boolean {
    if (b.date !== date) return false;
    if (b.status === 'confirmed' || b.status === 'completed') return true;
    if (b.status === 'pending_payment') {
      if (!b.holdExpiresAt) return true;
      return Date.now() <= Date.parse(b.holdExpiresAt);
    }
    return false;
  }

  public getVenueSlots(venueId: string, date: string): SlotAvailability[] {
    this.expireStaleHolds();
    const venue = this.getVenueById(venueId);
    if (!venue) return [];

    const checkDate = new Date(`${date}T12:00:00Z`);
    const dayOfWeek = checkDate.getUTCDay();
    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
    const price = isWeekend && venue.weekendPricePerHour ? venue.weekendPricePerHour : venue.pricePerHour;

    const dayBookings = this.data.bookings.filter(
      (b) => b.venueId === venueId && this.isBlockingBooking(b, date)
    );

    const istNow = getIstNowParts();
    const isToday = date === istNow.dateStr;
    const isPastDate = date < istNow.dateStr;

    const slots: SlotAvailability[] = [];

    for (let h = venue.openHour; h < venue.closeHour; h++) {
      const matching = dayBookings.find((b) => h >= b.startHour && h < b.endHour);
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
        isBooked,
        isPast,
        isPendingHold,
      });
    }

    return slots;
  }

  /**
   * Synchronous atomic booking creation — prevents double-booking and overlapping slot races.
   */
  public createBookingAtomic(
    bookingBuilder: (venue: Venue) => Booking
  ): { ok: true; booking: Booking } | { ok: false; status: number; error: string } {
    this.expireStaleHolds(false);

    // Peek candidate values via temporary build using dummy venue lookup first?
    // Caller resolves venueId and passes builder. We inspect candidate inside the critical section.
    const placeholderVenue = this.data.venues[0];
    if (!placeholderVenue) {
      return { ok: false, status: 404, error: 'Venue does not exist.' };
    }

    const candidate = bookingBuilder(placeholderVenue);
    const venue = this.getVenueById(candidate.venueId);
    if (!venue) {
      return { ok: false, status: 404, error: 'Venue does not exist.' };
    }

    const finalBooking = bookingBuilder(venue);

    if (!venue.isActive || !venue.isVerified || venue.verificationStatus !== 'verified' || venue.isCommissionBlocked) {
      return {
        ok: false,
        status: 400,
        error: 'This venue is currently unavailable for bookings.',
      };
    }

    if (finalBooking.startHour < venue.openHour || finalBooking.endHour > venue.closeHour) {
      return {
        ok: false,
        status: 400,
        error: `Selected time outside venue operating hours (${venue.openHour}:00 - ${venue.closeHour}:00).`,
      };
    }

    // Check slot overlap against ALL active confirmed/completed/unexpired-hold bookings
    const conflict = this.data.bookings.find(
      (b) =>
        b.venueId === finalBooking.venueId &&
        this.isBlockingBooking(b, finalBooking.date) &&
        finalBooking.startHour < b.endHour &&
        finalBooking.endHour > b.startHour
    );

    if (conflict) {
      return {
        ok: false,
        status: 409,
        error: `Slot ${finalBooking.startHour}:00 - ${finalBooking.endHour}:00 is already reserved or held. Please select another time.`,
      };
    }

    // Check past time in IST
    const slotStartMs = istSlotToEpochMs(finalBooking.date, finalBooking.startHour);
    if (slotStartMs <= Date.now()) {
      return {
        ok: false,
        status: 400,
        error: 'Selected time slot has already passed.',
      };
    }

    this.data.bookings.push(finalBooking);
    this.save();
    return { ok: true, booking: finalBooking };
  }

  public getUserBookings(userId: string): Booking[] {
    this.expireStaleHolds();
    return this.data.bookings
      .filter((b) => b.userId === userId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public getOwnerBookings(ownerId: string): Booking[] {
    this.expireStaleHolds();
    const ownedVenueIds = new Set(this.getOwnerVenues(ownerId).map((v) => v.id));
    return this.data.bookings
      .filter((b) => ownedVenueIds.has(b.venueId))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public getAllBookingsForAdmin(): Booking[] {
    this.expireStaleHolds();
    return [...this.data.bookings].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  public getBookingById(id: string): Booking | undefined {
    return this.data.bookings.find((b) => b.id === id);
  }

  public findBookingByRef(bookingRef: string): Booking | undefined {
    const clean = bookingRef.trim().toUpperCase();
    return this.data.bookings.find((b) => b.bookingRef.toUpperCase() === clean);
  }

  public findBookingByRazorpayOrderId(orderId: string): Booking | undefined {
    return this.data.bookings.find((b) => b.razorpayOrderId === orderId);
  }

  public isUtrAlreadyUsed(utr: string, excludeBookingId?: string): boolean {
    const clean = utr.trim().toUpperCase();
    return this.data.bookings.some(
      (b) =>
        b.id !== excludeBookingId &&
        b.utrReference &&
        b.utrReference.trim().toUpperCase() === clean &&
        b.status !== 'cancelled' &&
        b.status !== 'expired'
    );
  }

  public saveBookingUpdates(booking: Booking): Booking {
    const idx = this.data.bookings.findIndex((b) => b.id === booking.id);
    if (idx >= 0) {
      this.data.bookings[idx] = booking;
    }
    this.save();
    return booking;
  }

  // =========================================================
  // 5% COMMISSION LEDGER, REFUNDS & DUPLICATE-SAFE SETTLEMENTS
  // =========================================================
  public recordCommissionAccrual(booking: Booking, actorId?: string): void {
    // Prevent duplicate commission accrual for the same booking
    const alreadyAccrued = this.data.commissionLedger.some(
      (entry) => entry.bookingId === booking.id && entry.type === 'accrual' && entry.status === 'accrued'
    );
    if (alreadyAccrued || booking.isOwnerBlocked) return;

    const venue = this.getVenueById(booking.venueId);
    if (!venue) return;

    const rate = venue.commissionRate || 0.05;
    const base = booking.baseAmount ?? booking.turfEarnings ?? booking.amount;
    const commission = roundCurrency(booking.platformCommission ?? Math.round(base * rate));

    venue.unpaidCommission = roundCurrency((venue.unpaidCommission || 0) + commission);
    const threshold = venue.commissionThreshold || 300;
    if (venue.unpaidCommission >= threshold) {
      venue.isCommissionBlocked = true;
      venue.isActive = false;
    }

    this.data.commissionLedger.unshift({
      id: `com_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`,
      venueId: venue.id,
      venueName: venue.name,
      ownerId: venue.ownerId,
      bookingId: booking.id,
      bookingRef: booking.bookingRef,
      type: 'accrual',
      grossAmount: booking.amount,
      turfEarnings: booking.turfEarnings ?? base,
      commissionRate: rate,
      commissionAmount: commission,
      status: 'accrued',
      actorId,
      createdAt: new Date().toISOString(),
    });
  }

  public reverseCommissionOnCancelOrRefund(booking: Booking, actorId?: string): void {
    const accruedEntry = this.data.commissionLedger.find(
      (entry) => entry.bookingId === booking.id && entry.type === 'accrual' && entry.status === 'accrued'
    );
    if (!accruedEntry) return;

    accruedEntry.status = 'reversed';
    const venue = this.getVenueById(booking.venueId);
    if (venue) {
      if (!booking.commissionSettled) {
        venue.unpaidCommission = roundCurrency(
          Math.max(0, (venue.unpaidCommission || 0) - accruedEntry.commissionAmount)
        );
        const threshold = venue.commissionThreshold || 300;
        if (venue.unpaidCommission < threshold && venue.isCommissionBlocked) {
          venue.isCommissionBlocked = false;
          if (venue.verificationStatus === 'verified') {
            venue.isActive = true;
          }
        }
      }
    }

    this.data.commissionLedger.unshift({
      id: `com_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`,
      venueId: booking.venueId,
      venueName: booking.venueName,
      ownerId: venue?.ownerId || '',
      bookingId: booking.id,
      bookingRef: booking.bookingRef,
      type: 'reversal',
      grossAmount: booking.amount,
      turfEarnings: booking.turfEarnings ?? booking.baseAmount ?? 0,
      commissionRate: accruedEntry.commissionRate,
      commissionAmount: -accruedEntry.commissionAmount,
      status: 'reversed',
      reference: `REFUND_${booking.bookingRef}`,
      actorId,
      createdAt: new Date().toISOString(),
    });
  }

  public updateBookingStatus(
    bookingId: string,
    status: Booking['status'],
    paymentStatus?: Booking['paymentStatus'],
    actorId?: string
  ): Booking | null {
    const booking = this.getBookingById(bookingId);
    if (!booking) return null;

    const prevPaymentStatus = booking.paymentStatus;
    booking.status = status;

    if (status === 'confirmed' || status === 'completed') {
      booking.holdExpiresAt = undefined;
    }

    if (status === 'cancelled') {
      booking.cancelledAt = new Date().toISOString();
      if (prevPaymentStatus === 'paid') {
        booking.paymentStatus = 'refunded';
        booking.refundStatus = 'refund_initiated';
        this.reverseCommissionOnCancelOrRefund(booking, actorId);
      }
    } else if (paymentStatus) {
      booking.paymentStatus = paymentStatus;
      if (paymentStatus === 'paid' && prevPaymentStatus !== 'paid') {
        booking.paidAt = new Date().toISOString();
        booking.holdExpiresAt = undefined;
        this.recordCommissionAccrual(booking, actorId);
      } else if (paymentStatus === 'refunded' && prevPaymentStatus === 'paid') {
        booking.refundStatus = 'refunded';
        this.reverseCommissionOnCancelOrRefund(booking, actorId);
      }
    }

    this.save();
    return booking;
  }

  public settleCommission(
    venueId: string,
    requestedAmount: number,
    ref: string,
    actorId: string
  ): { ok: true; venue: Venue; settlement: SettlementRecord; message: string } | { ok: false; status: number; error: string } {
    const venue = this.getVenueById(venueId);
    if (!venue) {
      return { ok: false, status: 404, error: 'Venue not found.' };
    }

    const currentUnpaid = roundCurrency(venue.unpaidCommission || 0);
    if (currentUnpaid <= 0) {
      return { ok: false, status: 400, error: 'No unpaid platform commission due for this venue.' };
    }

    const cleanRef = (ref || '').trim();
    if (!cleanRef || cleanRef.length < 4) {
      return { ok: false, status: 400, error: 'Valid settlement transaction reference ID is required.' };
    }

    // Prevent duplicate settlement reference reuse for this venue
    const duplicateRef = this.data.settlements.some(
      (s) => s.venueId === venueId && s.reference.toLowerCase() === cleanRef.toLowerCase()
    );
    if (duplicateRef) {
      return {
        ok: false,
        status: 409,
        error: `Settlement reference "${cleanRef}" has already been recorded (duplicate settlement prevented).`,
      };
    }

    const settledAmount = requestedAmount > 0 ? Math.min(roundCurrency(requestedAmount), currentUnpaid) : currentUnpaid;
    const remaining = roundCurrency(Math.max(0, currentUnpaid - settledAmount));
    venue.unpaidCommission = remaining;

    if (settledAmount >= 200 && (venue.commissionThreshold || 300) < 1000) {
      venue.commissionThreshold = 1000;
    }

    const threshold = venue.commissionThreshold || 300;
    if (remaining < threshold && venue.isCommissionBlocked) {
      venue.isCommissionBlocked = false;
      if (venue.verificationStatus === 'verified') {
        venue.isActive = true;
      }
    }

    if (remaining === 0) {
      this.data.bookings
        .filter((b) => b.venueId === venueId && b.paymentStatus === 'paid' && !b.commissionSettled)
        .forEach((b) => {
          b.commissionSettled = true;
        });
    }

    const settlement: SettlementRecord = {
      id: `stl_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`,
      venueId: venue.id,
      venueName: venue.name,
      ownerId: venue.ownerId,
      amount: settledAmount,
      reference: cleanRef,
      status: 'completed',
      settledBy: actorId,
      settledAt: new Date().toISOString(),
    };
    this.data.settlements.unshift(settlement);

    this.data.commissionLedger.unshift({
      id: `com_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`,
      venueId: venue.id,
      venueName: venue.name,
      ownerId: venue.ownerId,
      type: 'settlement',
      grossAmount: settledAmount,
      turfEarnings: 0,
      commissionRate: venue.commissionRate || 0.05,
      commissionAmount: -settledAmount,
      status: 'settled',
      reference: cleanRef,
      actorId,
      createdAt: new Date().toISOString(),
    });

    this.save();
    return {
      ok: true,
      venue,
      settlement,
      message: `Commission of ₹${settledAmount} settled! Remaining due: ₹${remaining}. (Ref: ${cleanRef})`,
    };
  }

  public getCommissionLedger(filter?: { ownerId?: string; venueId?: string }): CommissionLedgerEntry[] {
    return this.data.commissionLedger.filter((item) => {
      if (filter?.ownerId && item.ownerId !== filter.ownerId) return false;
      if (filter?.venueId && item.venueId !== filter.venueId) return false;
      return true;
    });
  }

  public getSettlements(filter?: { ownerId?: string; venueId?: string }): SettlementRecord[] {
    return this.data.settlements.filter((item) => {
      if (filter?.ownerId && item.ownerId !== filter.ownerId) return false;
      if (filter?.venueId && item.venueId !== filter.venueId) return false;
      return true;
    });
  }

  // =========================================================
  // WEBHOOK DEDUP & ADMIN AUDIT LOGS
  // =========================================================
  public hasProcessedWebhook(eventId: string): boolean {
    return this.data.processedWebhooks.includes(eventId);
  }

  public markWebhookProcessed(eventId: string): void {
    if (!this.data.processedWebhooks.includes(eventId)) {
      this.data.processedWebhooks.push(eventId);
      if (this.data.processedWebhooks.length > 1000) {
        this.data.processedWebhooks = this.data.processedWebhooks.slice(-1000);
      }
      this.save();
    }
  }

  public recordAdminAudit(entry: Omit<AdminAuditLog, 'id' | 'createdAt'>): AdminAuditLog {
    const log: AdminAuditLog = {
      ...entry,
      id: `aud_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`,
      createdAt: new Date().toISOString(),
    };
    this.data.adminAuditLogs.unshift(log);
    if (this.data.adminAuditLogs.length > 500) {
      this.data.adminAuditLogs = this.data.adminAuditLogs.slice(0, 500);
    }
    this.save();
    return log;
  }

  public getAdminAuditLogs(limit: number = 100): AdminAuditLog[] {
    return this.data.adminAuditLogs.slice(0, limit);
  }

  // =========================================================
  // WALK-IN SLOT BLOCKER (Strict ownership)
  // =========================================================
  public blockSlot(
    venueId: string,
    ownerId: string,
    date: string,
    startHour: number,
    hours: number = 1,
    reason: string = 'Walk-in Cash Booking',
    isAdmin: boolean = false
  ): Booking | null {
    this.expireStaleHolds(false);
    const venue = this.getVenueById(venueId);
    if (!venue) return null;
    if (venue.ownerId !== ownerId && !isAdmin) return null;
    if (!Number.isInteger(startHour) || !Number.isInteger(hours) || hours < 1 || hours > 12) return null;
    if (startHour < venue.openHour || startHour + hours > venue.closeHour) return null;

    const endHour = startHour + hours;
    const existing = this.data.bookings.find(
      (b) =>
        b.venueId === venueId &&
        this.isBlockingBooking(b, date) &&
        startHour < b.endHour &&
        endHour > b.startHour
    );
    if (existing) return null;

    const booking: Booking = {
      id: `blk_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`,
      bookingRef: `BLK-${Math.floor(1000 + Math.random() * 9000)}`,
      userId: ownerId,
      userEmail: 'owner-blocked@bookmygame.local',
      venueId: venue.id,
      venueName: venue.name,
      venueArea: venue.area,
      sportSlug: venue.sports[0] || 'cricket',
      sportName: venue.sports[0] || 'cricket',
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

    this.data.bookings.push(booking);
    this.save();
    return booking;
  }

  public unblockSlot(
    venueId: string,
    ownerId: string,
    bookingId: string,
    isAdmin: boolean = false
  ): boolean {
    const venue = this.getVenueById(venueId);
    if (!venue) return false;
    if (venue.ownerId !== ownerId && !isAdmin) return false;

    const idx = this.data.bookings.findIndex(
      (b) => b.id === bookingId && b.venueId === venueId && b.isOwnerBlocked
    );
    if (idx === -1) return false;

    this.data.bookings.splice(idx, 1);
    this.save();
    return true;
  }

  public getBlockedSlots(
    venueId: string,
    ownerId: string,
    date?: string,
    isAdmin: boolean = false
  ): Booking[] {
    const venue = this.getVenueById(venueId);
    if (!venue) return [];
    if (venue.ownerId !== ownerId && !isAdmin) return [];

    return this.data.bookings.filter((b) => {
      const matchVenue = b.venueId === venueId && b.isOwnerBlocked && b.status === 'confirmed';
      if (!matchVenue) return false;
      if (date) return b.date === date;
      return true;
    });
  }

  // =========================================================
  // REVIEWS & BACKUP/RESTORE
  // =========================================================
  public getVenueReviews(venueId: string): Review[] {
    return this.data.reviews.filter((r) => r.venueId === venueId);
  }

  public addReview(review: Review): Review {
    this.data.reviews.push(review);
    const venueReviews = this.getVenueReviews(review.venueId);
    const avg = venueReviews.reduce((sum, r) => sum + r.rating, 0) / venueReviews.length;
    const venue = this.getVenueById(review.venueId);
    if (venue) {
      venue.rating = parseFloat(avg.toFixed(1));
      venue.reviewCount = venueReviews.length;
    }
    this.save();
    return review;
  }

  public exportBackup(): any {
    monitor.recordBackup();
    return {
      version: '2.0.0',
      exportedAt: new Date().toISOString(),
      platform: 'Book My Game — Kurnool',
      venues: this.data.venues,
      bookings: this.data.bookings,
      sports: this.data.sports,
      reviews: this.data.reviews,
      commissionLedger: this.data.commissionLedger,
      settlements: this.data.settlements,
      adminAuditLogs: this.data.adminAuditLogs,
      users: this.data.users.map(({ passwordHash: _pw, ...safeUser }) => safeUser),
    };
  }

  public restoreBackup(imported: any): boolean {
    if (!imported || (!Array.isArray(imported.venues) && !Array.isArray(imported.bookings))) {
      return false;
    }

    const dummyIds = new Set(['ven_1', 'ven_2', 'ven_3', 'ven_4', 'ven_5']);

    if (Array.isArray(imported.venues)) {
      this.data.venues = imported.venues.filter((v: any) => !dummyIds.has(v.id));
    }
    if (Array.isArray(imported.bookings)) {
      this.data.bookings = imported.bookings.filter((b: any) => !dummyIds.has(b.venueId));
    }
    if (Array.isArray(imported.reviews)) {
      this.data.reviews = imported.reviews.filter((r: any) => !dummyIds.has(r.venueId));
    }
    if (Array.isArray(imported.sports) && imported.sports.length > 0) {
      this.data.sports = imported.sports;
    }
    if (Array.isArray(imported.commissionLedger)) {
      this.data.commissionLedger = imported.commissionLedger;
    }
    if (Array.isArray(imported.settlements)) {
      this.data.settlements = imported.settlements;
    }
    if (Array.isArray(imported.users)) {
      for (const impUser of imported.users) {
        if (
          impUser?.email &&
          !this.data.users.some((u) => u.id === impUser.id || u.email.toLowerCase() === impUser.email.toLowerCase())
        ) {
          this.data.users.push(impUser);
        }
      }
    }

    this.save();
    monitor.recordBackup();
    return true;
  }
}

export const store = new Store();
