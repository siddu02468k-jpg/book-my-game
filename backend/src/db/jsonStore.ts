import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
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

const DATA_FILE = path.join(__dirname, '..', '..', 'data.json');
const TEMP_FILE = path.join(__dirname, '..', '..', 'data.json.tmp');

interface DatabaseSchema {
  users: User[];
  loginLogs: LoginRecord[];
  sports: Sport[];
  venues: Venue[];
  resources: VenueResource[];
  bookings: Booking[];
  reviews: Review[];
  commissionLedger: CommissionLedgerEntry[];
  settlements: SettlementRecord[];
  adminAuditLogs: AdminAuditLog[];
  manualRefundAudits: ManualRefundAuditRecord[];
  processedWebhooks: string[];
  revokedTokens?: Record<string, number>;
}

export class JsonStore implements IBookMyGameStore {
  public readonly backendType = 'json' as const;

  private data: DatabaseSchema = {
    users: [],
    loginLogs: [],
    sports: [],
    venues: [],
    resources: [],
    bookings: [],
    reviews: [],
    commissionLedger: [],
    settlements: [],
    adminAuditLogs: [],
    manualRefundAudits: [],
    processedWebhooks: [],
    revokedTokens: {},
  };

  private holdSweeperTimer: NodeJS.Timeout | null = null;
  private initialized = false;
  private inFlightWebhooks = new Set<string>();

  public async init(): Promise<void> {
    if (this.initialized) return;
    this.loadSync();
    this.holdSweeperTimer = setInterval(() => {
      void this.expireStaleHolds();
    }, 60 * 1000);
    this.holdSweeperTimer.unref();
    this.initialized = true;
  }

  public async ping(): Promise<boolean> {
    return fs.existsSync(DATA_FILE) || this.initialized;
  }

  public async close(): Promise<void> {
    if (this.holdSweeperTimer) {
      clearInterval(this.holdSweeperTimer);
      this.holdSweeperTimer = null;
    }
  }

  private loadSync(): void {
    try {
      if (fs.existsSync(DATA_FILE)) {
        const raw = fs.readFileSync(DATA_FILE, 'utf-8');
        const parsed = JSON.parse(raw);

        this.data = {
          users: Array.isArray(parsed.users) ? parsed.users : [],
          loginLogs: Array.isArray(parsed.loginLogs) ? parsed.loginLogs : [],
          sports: Array.isArray(parsed.sports) ? parsed.sports : [],
          venues: Array.isArray(parsed.venues) ? parsed.venues : [],
          resources: Array.isArray(parsed.resources) ? parsed.resources : [],
          bookings: Array.isArray(parsed.bookings) ? parsed.bookings : [],
          reviews: Array.isArray(parsed.reviews) ? parsed.reviews : [],
          commissionLedger: Array.isArray(parsed.commissionLedger) ? parsed.commissionLedger : [],
          settlements: Array.isArray(parsed.settlements) ? parsed.settlements : [],
          adminAuditLogs: Array.isArray(parsed.adminAuditLogs) ? parsed.adminAuditLogs : [],
          manualRefundAudits: Array.isArray(parsed.manualRefundAudits) ? parsed.manualRefundAudits : [],
          processedWebhooks: Array.isArray(parsed.processedWebhooks) ? parsed.processedWebhooks : [],
          revokedTokens: parsed.revokedTokens && typeof parsed.revokedTokens === 'object' ? parsed.revokedTokens : {},
        };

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

        const dummyIds = new Set(['ven_1', 'ven_2', 'ven_3', 'ven_4', 'ven_5']);
        this.data.venues = this.data.venues
          .filter((v) => !dummyIds.has(v.id))
          .map((v) => ({
            ...v,
            commissionRate: !v.commissionRate || v.commissionRate === 0.09 ? 0.05 : v.commissionRate,
          }));
        this.data.resources = this.data.resources
          .filter((r) => r && r.venueId && !dummyIds.has(r.venueId))
          .map((r) => ({
            ...r,
            status: r.status || (r.isActive !== false ? 'active' : 'disabled'),
            isActive: (r.status || (r.isActive !== false ? 'active' : 'disabled')) === 'active',
            maintenanceWindows: Array.isArray(r.maintenanceWindows) ? r.maintenanceWindows : [],
          }));
        this.data.bookings = this.data.bookings.filter((b) => !dummyIds.has(b.venueId));
        this.data.reviews = this.data.reviews.filter((r) => !dummyIds.has(r.venueId));

        // Safe multi-resource backfill migration for legacy venues & bookings
        for (const v of this.data.venues) {
          this.ensureDefaultResourceSync(v);
        }
        for (const b of this.data.bookings) {
          if (!b.resourceId) {
            const defaultRes =
              this.data.resources.find((r) => r.venueId === b.venueId && r.isDefault) ||
              this.data.resources.find((r) => r.venueId === b.venueId);
            b.resourceId = defaultRes ? defaultRes.id : `res_default_${b.venueId}`;
            if (!b.resourceName && defaultRes) {
              b.resourceName = defaultRes.name;
            }
          } else if (!b.resourceName) {
            const matchedRes = this.data.resources.find((r) => r.id === b.resourceId);
            if (matchedRes) b.resourceName = matchedRes.name;
          }
        }

        this.expireStaleHoldsSync(false);
        this.saveSync();
      } else {
        this.data = {
          users: [],
          loginLogs: [],
          sports: [...INITIAL_SPORTS],
          venues: [],
          resources: [],
          bookings: [],
          reviews: [],
          commissionLedger: [],
          settlements: [],
          adminAuditLogs: [],
          manualRefundAudits: [],
          processedWebhooks: [],
          revokedTokens: {},
        };
        this.saveSync();
      }
    } catch (err) {
      console.error('🚨 [JSON_STORE] Failed to load data.json cleanly:', err);
    }
  }

  private saveSync(): void {
    try {
      // Prune expired revoked tokens before persisting
      const now = Date.now();
      const cleanedRevoked: Record<string, number> = {};
      for (const [jti, exp] of Object.entries(this.data.revokedTokens || {})) {
        if (exp > now) cleanedRevoked[jti] = exp;
      }
      this.data.revokedTokens = cleanedRevoked;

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
      console.error('🚨 [JSON_STORE] Failed to save data.json:', err);
    }
  }

  public async getCounts(): Promise<DbCounts> {
    return {
      venues: this.data.venues.length,
      resources: this.data.resources.length,
      bookings: this.data.bookings.length,
      users: this.data.users.length,
      sports: this.data.sports.length,
      backendType: 'json',
    };
  }

  // =========================================================
  // AUTH / REVOCATION & USERS
  // =========================================================
  public async revokeToken(jti: string, expiresAtMs: number): Promise<void> {
    if (!this.data.revokedTokens) this.data.revokedTokens = {};
    this.data.revokedTokens[jti] = expiresAtMs;
    this.saveSync();
  }

  public async isTokenRevoked(jti: string): Promise<boolean> {
    const exp = this.data.revokedTokens?.[jti];
    return Boolean(exp && exp >= Date.now());
  }

  public async findUserByEmail(email: string): Promise<User | undefined> {
    const clean = email.trim().toLowerCase();
    return this.data.users.find((u) => u.email.trim().toLowerCase() === clean);
  }

  public async findUserById(id: string): Promise<User | undefined> {
    return this.data.users.find((u) => u.id === id);
  }

  public async createUser(user: User): Promise<User> {
    this.data.users.push(user);
    this.saveSync();
    return user;
  }

  public async updateUser(user: User): Promise<User> {
    const idx = this.data.users.findIndex(
      (u) => u.id === user.id || u.email.toLowerCase() === user.email.toLowerCase()
    );
    if (idx >= 0) {
      this.data.users[idx] = { ...this.data.users[idx], ...user };
    } else {
      this.data.users.push(user);
    }
    this.saveSync();
    return user;
  }

  public async updateUserRole(
    userId: string,
    role: 'player' | 'owner' | 'admin',
    revokePriorTokens: boolean = true
  ): Promise<User | null> {
    const user = this.data.users.find((u) => u.id === userId);
    if (!user) return null;
    user.role = role;
    if (revokePriorTokens) {
      // Truncate to whole-second JWT iat resolution so prior tokens are revoked without breaking immediate re-login
      user.tokenValidAfter = Math.floor(Date.now() / 1000) * 1000;
    }
    this.saveSync();
    return user;
  }

  public async recordLoginEvent(record: LoginRecord): Promise<LoginRecord> {
    this.data.loginLogs.unshift(record);
    if (this.data.loginLogs.length > 500) {
      this.data.loginLogs = this.data.loginLogs.slice(0, 500);
    }
    this.saveSync();
    return record;
  }

  public async getUserLoginHistory(userId: string): Promise<LoginRecord[]> {
    return this.data.loginLogs.filter((l) => l.userId === userId);
  }

  public async getAllUsers(): Promise<User[]> {
    return this.data.users;
  }

  public async getAllLoginLogsForAdmin(limit: number = 100): Promise<LoginRecord[]> {
    return this.data.loginLogs.slice(0, limit);
  }

  // =========================================================
  // SPORTS
  // =========================================================
  public async getSports(): Promise<Sport[]> {
    if (this.data.sports.length === 0) {
      this.data.sports = [...INITIAL_SPORTS];
    }
    return this.data.sports.filter((s) => s.isActive !== false);
  }

  public async getAllSportsForAdmin(): Promise<Sport[]> {
    if (this.data.sports.length === 0) {
      this.data.sports = [...INITIAL_SPORTS];
    }
    return this.data.sports;
  }

  public async toggleSportActive(sportId: string): Promise<Sport | null> {
    const sport = this.data.sports.find((s) => s.id === sportId);
    if (!sport) return null;
    sport.isActive = !sport.isActive;
    this.saveSync();
    return sport;
  }

  // =========================================================
  // VENUES
  // =========================================================
  public async getVenues(filter?: { sport?: string; area?: string; search?: string; sort?: string }): Promise<Venue[]> {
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
    return result.map((v) => this.withResourcesAttached(v));
  }

  private ensureDefaultResourceSync(venue: Venue): VenueResource {
    const existing = this.data.resources.find((r) => r.venueId === venue.id);
    if (existing) return existing;
    const def: VenueResource = {
      id: `res_default_${venue.id}`,
      venueId: venue.id,
      name: 'Main Court / Turf',
      sportSlug: venue.sports?.length === 1 ? venue.sports[0] : undefined,
      pricePerHour: venue.pricePerHour,
      weekendPricePerHour: venue.weekendPricePerHour,
      withLightsPricePerHour: venue.withLightsPricePerHour,
      weekendWithLightsPricePerHour: venue.weekendWithLightsPricePerHour,
      isActive: true,
      status: 'active',
      maintenanceWindows: [],
      isDefault: true,
      createdAt: venue.createdAt || new Date().toISOString(),
    };
    this.data.resources.push(def);
    return def;
  }

  private withResourcesAttached(venue: Venue): Venue {
    const resources = this.data.resources
      .filter((r) => r.venueId === venue.id)
      .sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)) || a.name.localeCompare(b.name));
    return { ...venue, resources };
  }

  private resolveResourceSync(venue: Venue, resourceId?: string, sportSlug?: string): VenueResource | undefined {
    const venueResources = this.data.resources.filter((r) => r.venueId === venue.id);
    if (venueResources.length === 0) {
      this.ensureDefaultResourceSync(venue);
    }
    if (resourceId) {
      return this.data.resources.find((r) => r.id === resourceId && r.venueId === venue.id);
    }
    const cleanSport = sportSlug ? sportSlug.trim().toLowerCase() : undefined;
    if (cleanSport) {
      return (
        this.data.resources.find(
          (r) =>
            r.venueId === venue.id &&
            r.isActive &&
            r.status === 'active' &&
            r.sportSlug?.toLowerCase() === cleanSport
        ) ||
        this.data.resources.find(
          (r) => r.venueId === venue.id && r.isActive && r.status === 'active' && !r.sportSlug
        ) ||
        this.data.resources.find((r) => r.venueId === venue.id && r.sportSlug?.toLowerCase() === cleanSport) ||
        this.data.resources.find((r) => r.venueId === venue.id && !r.sportSlug)
      );
    }
    return (
      this.data.resources.find((r) => r.venueId === venue.id && r.isActive && r.status === 'active' && r.isDefault) ||
      this.data.resources.find((r) => r.venueId === venue.id && r.isActive && r.status === 'active') ||
      this.data.resources.find((r) => r.venueId === venue.id)
    );
  }

  public async getVenueBySlug(slug: string): Promise<Venue | undefined> {
    const found = this.data.venues.find(
      (v) => v.slug === slug && v.isActive && v.isVerified === true && v.verificationStatus === 'verified'
    );
    return found ? this.withResourcesAttached(found) : undefined;
  }

  public async getVenueById(id: string): Promise<Venue | undefined> {
    const found = this.data.venues.find((v) => v.id === id);
    return found ? this.withResourcesAttached(found) : undefined;
  }

  public async getOwnerVenues(ownerId: string): Promise<Venue[]> {
    return this.data.venues.filter((v) => v.ownerId === ownerId).map((v) => this.withResourcesAttached(v));
  }

  public async getAllVenuesForAdmin(): Promise<Venue[]> {
    return this.data.venues.map((v) => this.withResourcesAttached(v));
  }

  public async setVenueVerification(
    venueId: string,
    status: 'verified' | 'under_review' | 'rejected'
  ): Promise<Venue | null> {
    const venue = this.data.venues.find((v) => v.id === venueId);
    if (!venue) return null;
    venue.verificationStatus = status;
    venue.isVerified = status === 'verified';
    if (status === 'verified' && !venue.isCommissionBlocked) {
      venue.isActive = true;
    } else if (status === 'rejected') {
      venue.isActive = false;
    }
    venue.updatedAt = new Date().toISOString();
    this.saveSync();
    return venue;
  }

  public async createVenue(venue: Venue): Promise<Venue> {
    const { resources: initialResources, ...venueRecord } = venue;
    this.data.venues.push(venueRecord);
    if (Array.isArray(initialResources) && initialResources.length > 0) {
      for (const r of initialResources) {
        const status = r.status || (r.isActive !== false ? 'active' : 'disabled');
        this.data.resources.push({
          ...r,
          venueId: venueRecord.id,
          status,
          isActive: status === 'active',
          maintenanceWindows: Array.isArray(r.maintenanceWindows) ? r.maintenanceWindows : [],
        });
      }
    } else {
      this.ensureDefaultResourceSync(venueRecord);
    }
    this.saveSync();
    return this.withResourcesAttached(venueRecord);
  }

  public async updateVenue(
    venueId: string,
    ownerId: string,
    isAdmin: boolean,
    updates: Partial<Venue>
  ): Promise<Venue | null> {
    const venue = this.data.venues.find((v) => v.id === venueId && (v.ownerId === ownerId || isAdmin));
    if (!venue) return null;
    Object.assign(venue, updates, { updatedAt: new Date().toISOString() });
    this.saveSync();
    return venue;
  }

  public async toggleVenueActive(venueId: string, ownerId: string, isAdmin: boolean = false): Promise<Venue | null> {
    const venue = this.data.venues.find((v) => v.id === venueId && (v.ownerId === ownerId || isAdmin));
    if (!venue) return null;
    if (!venue.isActive && (venue.isCommissionBlocked || venue.verificationStatus !== 'verified') && !isAdmin) {
      return null;
    }
    venue.isActive = !venue.isActive;
    venue.updatedAt = new Date().toISOString();
    this.saveSync();
    return venue;
  }

  public async toggleVenueActiveByAdmin(venueId: string): Promise<Venue | null> {
    const venue = this.data.venues.find((v) => v.id === venueId);
    if (!venue) return null;
    venue.isActive = !venue.isActive;
    venue.updatedAt = new Date().toISOString();
    this.saveSync();
    return venue;
  }

  public async toggleVenueFeaturedByAdmin(venueId: string): Promise<Venue | null> {
    const venue = this.data.venues.find((v) => v.id === venueId);
    if (!venue) return null;
    venue.isFeatured = !venue.isFeatured;
    venue.updatedAt = new Date().toISOString();
    this.saveSync();
    return venue;
  }

  public async deleteVenueByAdmin(venueId: string): Promise<boolean> {
    const idx = this.data.venues.findIndex((v) => v.id === venueId);
    if (idx === -1) return false;
    this.data.venues.splice(idx, 1);
    this.data.resources = this.data.resources.filter((r) => r.venueId !== venueId);
    this.saveSync();
    return true;
  }

  public async deleteVenueByOwner(venueId: string, ownerId: string): Promise<{ ok: boolean; error?: string }> {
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
    this.data.resources = this.data.resources.filter((r) => r.venueId !== venueId);
    this.saveSync();
    return { ok: true };
  }

  public async updateVenueUpi(venueId: string, ownerId: string, upiId: string, isAdmin: boolean = false): Promise<Venue | null> {
    const venue = this.data.venues.find((v) => v.id === venueId && (v.ownerId === ownerId || isAdmin));
    if (!venue) return null;
    venue.ownerUpiId = upiId.trim();
    venue.updatedAt = new Date().toISOString();
    this.saveSync();
    return this.withResourcesAttached(venue);
  }

  // =========================================================
  // VENUE RESOURCES (COURTS / NETS / TURFS)
  // =========================================================
  public async getVenueResources(venueId: string, includeUnavailable: boolean = true): Promise<VenueResource[]> {
    const venue = this.data.venues.find((v) => v.id === venueId);
    if (!venue) return [];
    let resources = this.data.resources.filter((r) => r.venueId === venueId);
    if (resources.length === 0) {
      this.ensureDefaultResourceSync(venue);
      this.saveSync();
      resources = this.data.resources.filter((r) => r.venueId === venueId);
    }
    const filtered = includeUnavailable ? resources : resources.filter((r) => r.isActive && r.status === 'active');
    return filtered.sort(
      (a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)) || a.name.localeCompare(b.name)
    );
  }

  public async getResourceById(resourceId: string): Promise<VenueResource | undefined> {
    return this.data.resources.find((r) => r.id === resourceId);
  }

  public async createVenueResource(resource: VenueResource): Promise<VenueResource> {
    const status = resource.status || (resource.isActive !== false ? 'active' : 'disabled');
    const created: VenueResource = {
      ...resource,
      status,
      isActive: status === 'active',
      maintenanceWindows: Array.isArray(resource.maintenanceWindows) ? resource.maintenanceWindows : [],
      createdAt: resource.createdAt || new Date().toISOString(),
    };
    this.data.resources.push(created);
    this.saveSync();
    return created;
  }

  public async updateVenueResource(
    resourceId: string,
    venueId: string,
    updates: Partial<VenueResource>
  ): Promise<VenueResource | null> {
    const resource = this.data.resources.find((r) => r.id === resourceId && r.venueId === venueId);
    if (!resource) return null;
    const nextStatus =
      updates.status !== undefined
        ? updates.status
        : updates.isActive !== undefined
          ? updates.isActive
            ? 'active'
            : resource.status === 'maintenance'
              ? 'maintenance'
              : 'disabled'
          : resource.status;
    Object.assign(resource, updates, {
      id: resource.id,
      venueId: resource.venueId,
      status: nextStatus,
      isActive: nextStatus === 'active',
      maintenanceWindows: Array.isArray(updates.maintenanceWindows)
        ? updates.maintenanceWindows
        : resource.maintenanceWindows || [],
      updatedAt: new Date().toISOString(),
    });
    this.saveSync();
    return resource;
  }

  public async deleteVenueResource(resourceId: string, venueId: string): Promise<{ ok: boolean; error?: string }> {
    const idx = this.data.resources.findIndex((r) => r.id === resourceId && r.venueId === venueId);
    if (idx === -1) {
      return { ok: false, error: 'Resource not found for this venue.' };
    }
    const totalForVenue = this.data.resources.filter((r) => r.venueId === venueId).length;
    if (totalForVenue <= 1) {
      return { ok: false, error: 'Cannot delete the only remaining resource for a venue.' };
    }
    const activeBooking = this.data.bookings.some(
      (b) =>
        b.venueId === venueId &&
        b.resourceId === resourceId &&
        (b.status === 'confirmed' || b.status === 'pending_payment')
    );
    if (activeBooking) {
      return { ok: false, error: 'Cannot delete a resource with active or pending bookings.' };
    }
    this.data.resources.splice(idx, 1);
    this.saveSync();
    return { ok: true };
  }

  // =========================================================
  // SLOTS & BOOKING ENGINE
  // =========================================================
  private expireStaleHoldsSync(persist: boolean = true): number {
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
      this.saveSync();
    }
    return changed;
  }

  public async expireStaleHolds(persist: boolean = true): Promise<number> {
    return this.expireStaleHoldsSync(persist);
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

  public async getVenueSlots(
    venueId: string,
    date: string,
    resourceId?: string,
    withLights: boolean = false
  ): Promise<SlotAvailability[]> {
    this.expireStaleHoldsSync();
    const venue = this.data.venues.find((v) => v.id === venueId);
    if (!venue) return [];

    const resource = this.resolveResourceSync(venue, resourceId);
    if (resourceId && !resource) return [];

    const withoutLightsPrice = resolveSlotHourlyRate({ venue, resource, date, withLights: false }).hourlyRate;
    const withLightsPrice = resolveSlotHourlyRate({ venue, resource, date, withLights: true }).hourlyRate;
    const price = withLights ? withLightsPrice : withoutLightsPrice;

    const targetResourceId = resource?.id || `res_default_${venueId}`;
    const dayBookings = this.data.bookings.filter(
      (b) =>
        b.venueId === venueId &&
        (b.resourceId || `res_default_${b.venueId}`) === targetResourceId &&
        this.isBlockingBooking(b, date)
    );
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
        resourceId: targetResourceId,
      });
    }
    return slots;
  }

  public async createBookingAtomic(
    venueId: string,
    bookingBuilder: (venue: Venue, resource: VenueResource) => Booking,
    resourceId?: string,
    sportSlug?: string
  ): Promise<{ ok: true; booking: Booking } | { ok: false; status: number; error: string }> {
    this.expireStaleHoldsSync(false);
    const venue = this.data.venues.find((v) => v.id === venueId);
    if (!venue) {
      return { ok: false, status: 404, error: 'Venue does not exist.' };
    }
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

    const resource = this.resolveResourceSync(venue, resourceId, cleanRequestedSport);
    if (!resource) {
      return {
        ok: false,
        status: resourceId ? 404 : 400,
        error: resourceId
          ? 'Selected resource does not exist for this venue.'
          : `No bookable resource configured for "${cleanRequestedSport || 'requested sport'}" at ${venue.name}.`,
      };
    }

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

    const conflict = this.data.bookings.find(
      (b) =>
        b.venueId === finalBooking.venueId &&
        (b.resourceId || `res_default_${b.venueId}`) === finalBooking.resourceId &&
        this.isBlockingBooking(b, finalBooking.date) &&
        finalBooking.startHour < b.endHour &&
        finalBooking.endHour > b.startHour
    );
    if (conflict) {
      return {
        ok: false,
        status: 409,
        error: `Slot ${finalBooking.startHour}:00 - ${finalBooking.endHour}:00 on ${resource.name} is already reserved or held. Please select another time.`,
      };
    }

    const slotStartMs = istSlotToEpochMs(finalBooking.date, finalBooking.startHour);
    if (slotStartMs <= Date.now()) {
      return { ok: false, status: 400, error: 'Selected time slot has already passed.' };
    }

    this.data.bookings.push(finalBooking);
    this.saveSync();
    return { ok: true, booking: finalBooking };
  }

  public async getUserBookings(userId: string): Promise<Booking[]> {
    this.expireStaleHoldsSync();
    return this.data.bookings
      .filter((b) => b.userId === userId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public async getOwnerBookings(ownerId: string): Promise<Booking[]> {
    this.expireStaleHoldsSync();
    const ownedVenueIds = new Set(this.data.venues.filter((v) => v.ownerId === ownerId).map((v) => v.id));
    return this.data.bookings
      .filter((b) => ownedVenueIds.has(b.venueId))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public async getAllBookingsForAdmin(): Promise<Booking[]> {
    this.expireStaleHoldsSync();
    return [...this.data.bookings].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  public async getBookingById(id: string): Promise<Booking | undefined> {
    return this.data.bookings.find((b) => b.id === id);
  }

  public async findBookingByRef(bookingRef: string): Promise<Booking | undefined> {
    const clean = bookingRef.trim().toUpperCase();
    return this.data.bookings.find((b) => b.bookingRef.toUpperCase() === clean);
  }

  public async findBookingByRazorpayOrderId(orderId: string): Promise<Booking | undefined> {
    return this.data.bookings.find((b) => b.razorpayOrderId === orderId);
  }

  public async findBookingByRazorpayPaymentId(paymentId: string): Promise<Booking | undefined> {
    return this.data.bookings.find((b) => b.razorpayPaymentId === paymentId);
  }

  public async isUtrAlreadyUsed(utr: string, excludeBookingId?: string): Promise<boolean> {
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

  public async saveBookingUpdates(booking: Booking): Promise<Booking> {
    const idx = this.data.bookings.findIndex((b) => b.id === booking.id);
    if (idx >= 0) {
      this.data.bookings[idx] = booking;
    }
    this.saveSync();
    return booking;
  }

  public async reserveRefundRequest(input: ReserveRefundInput): Promise<ReserveRefundResult> {
    const idx = this.data.bookings.findIndex((b) => b.id === input.bookingId);
    if (idx === -1) {
      return { ok: false, status: 404, error: 'Booking not found.' };
    }
    const result = applyReserveRefund(this.data.bookings[idx], input);
    if (!result.ok) {
      return result;
    }
    if (!result.idempotentReplay) {
      this.data.bookings[idx] = result.booking;
      this.saveSync();
    }
    return result;
  }

  private finalizeRefundRequestSync(input: FinalizeRefundInput, persist: boolean = true): Booking | null {
    const idx = this.data.bookings.findIndex((b) => b.id === input.bookingId);
    if (idx === -1) return null;

    const plan = applyFinalizeRefund(this.data.bookings[idx], input);
    if (!plan.changed) {
      return plan.booking;
    }

    if (plan.shouldReverseCommission) {
      const reversed = this.reverseCommissionSync(plan.booking, input.actorId, plan.reverseRatio);
      if (reversed > 0) {
        plan.booking.commissionReversed = roundCurrency((plan.booking.commissionReversed || 0) + reversed);
      }
    }

    this.data.bookings[idx] = plan.booking;
    if (persist) {
      this.saveSync();
    }
    return plan.booking;
  }

  public async finalizeRefundRequest(input: FinalizeRefundInput): Promise<Booking | null> {
    return this.finalizeRefundRequestSync(input, true);
  }

  public async confirmManualRefund(input: ConfirmManualRefundInput): Promise<ConfirmManualRefundResult> {
    const idx = this.data.bookings.findIndex((b) => b.id === input.bookingId);
    if (idx === -1) {
      return { ok: false, status: 404, error: 'Booking not found.' };
    }

    const plan = applyConfirmManualRefund(this.data.bookings[idx], input);
    if (!plan.ok) {
      return { ok: false, status: plan.status, error: plan.error, booking: plan.booking };
    }

    const reversed = this.reverseCommissionSync(plan.booking, input.actorId, plan.reverseRatio);
    if (reversed > 0) {
      plan.booking.commissionReversed = roundCurrency((plan.booking.commissionReversed || 0) + reversed);
    }

    if (!Array.isArray(this.data.manualRefundAudits)) {
      this.data.manualRefundAudits = [];
    }
    this.data.bookings[idx] = plan.booking;
    this.data.manualRefundAudits.unshift({ ...plan.auditRecord });
    this.saveSync();
    return {
      ok: true,
      status: 200,
      booking: plan.booking,
      confirmedRequest: plan.confirmedRequest,
      auditRecord: { ...plan.auditRecord },
      message: `Manual refund of ₹${plan.confirmedDelta} confirmed by ${input.actorId} for ${plan.booking.bookingRef}.`,
    };
  }

  public async getManualRefundAudits(filter?: { bookingId?: string }): Promise<ManualRefundAuditRecord[]> {
    const list = Array.isArray(this.data.manualRefundAudits) ? this.data.manualRefundAudits : [];
    const filtered = filter?.bookingId ? list.filter((a) => a.bookingId === filter.bookingId) : list;
    return filtered.map((a) => ({ ...a }));
  }

  private recordCommissionAccrualSync(booking: Booking, actorId?: string): void {
    const alreadyAccrued = this.data.commissionLedger.some(
      (entry) => entry.bookingId === booking.id && entry.type === 'accrual' && entry.status === 'accrued'
    );
    if (alreadyAccrued || booking.isOwnerBlocked) return;

    const venue = this.data.venues.find((v) => v.id === booking.venueId);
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
      id: `com_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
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

  private reverseCommissionSync(booking: Booking, actorId?: string, ratio: number = 1): number {
    const accruedEntry = this.data.commissionLedger.find(
      (entry) => entry.bookingId === booking.id && entry.type === 'accrual' && entry.status === 'accrued'
    );
    if (!accruedEntry) return 0;

    const boundedRatio = Math.min(1, Math.max(0, ratio));
    const alreadyReversed = roundCurrency(booking.commissionReversed || 0);
    const maxReversible = roundCurrency(Math.max(0, accruedEntry.commissionAmount - alreadyReversed));
    const reverseAmount = Math.min(maxReversible, roundCurrency(accruedEntry.commissionAmount * boundedRatio));
    if (reverseAmount <= 0) return 0;

    if (alreadyReversed + reverseAmount >= accruedEntry.commissionAmount - 0.01) {
      accruedEntry.status = 'reversed';
    }

    const venue = this.data.venues.find((v) => v.id === booking.venueId);
    if (venue && !booking.commissionSettled) {
      venue.unpaidCommission = roundCurrency(Math.max(0, (venue.unpaidCommission || 0) - reverseAmount));
      const threshold = venue.commissionThreshold || 300;
      if (venue.unpaidCommission < threshold && venue.isCommissionBlocked) {
        venue.isCommissionBlocked = false;
        if (venue.verificationStatus === 'verified') {
          venue.isActive = true;
        }
      }
    }

    this.data.commissionLedger.unshift({
      id: `com_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      venueId: booking.venueId,
      venueName: booking.venueName,
      ownerId: venue?.ownerId || '',
      bookingId: booking.id,
      bookingRef: booking.bookingRef,
      type: 'reversal',
      grossAmount: booking.amount,
      turfEarnings: booking.turfEarnings ?? booking.baseAmount ?? 0,
      commissionRate: accruedEntry.commissionRate,
      commissionAmount: -reverseAmount,
      status: 'reversed',
      reference: `REFUND_${booking.bookingRef}`,
      actorId,
      createdAt: new Date().toISOString(),
    });

    return reverseAmount;
  }

  public async updateBookingStatus(
    bookingId: string,
    status: Booking['status'],
    paymentStatus?: Booking['paymentStatus'],
    actorId?: string,
    refundDetails?: RefundTransitionDetails
  ): Promise<Booking | null> {
    const booking = this.data.bookings.find((b) => b.id === bookingId);
    if (!booking) return null;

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
          const reversed = this.reverseCommissionSync(booking, actorId, ratio);
          if (reversed > 0) booking.commissionReversed = roundCurrency((booking.commissionReversed || 0) + reversed);
        } else {
          // Never auto-mark payment refunded or reverse commission without confirmed payout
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
        this.recordCommissionAccrualSync(booking, actorId);
      } else if (
        prevPaymentStatus === 'paid' &&
        (paymentStatus === 'refunded' ||
          (Boolean(refundDetails?.commissionReverseRatio) &&
            refundDetails?.refundStatus !== 'refund_failed' &&
            refundDetails?.refundStatus !== 'refund_initiated'))
      ) {
        booking.refundStatus = refundDetails?.refundStatus || 'refunded';
        const reversed = this.reverseCommissionSync(booking, actorId, ratio);
        if (reversed > 0) booking.commissionReversed = roundCurrency((booking.commissionReversed || 0) + reversed);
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

    this.saveSync();
    return booking;
  }

  // =========================================================
  // SETTLEMENTS & LEDGER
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
    const venue = this.data.venues.find((v) => v.id === venueId);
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
      id: `stl_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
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
      id: `com_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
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

    this.saveSync();
    return {
      ok: true,
      venue,
      settlement,
      message: `Commission of ₹${settledAmount} settled! Remaining due: ₹${remaining}. (Ref: ${cleanRef})`,
    };
  }

  public async getCommissionLedger(filter?: { ownerId?: string; venueId?: string }): Promise<CommissionLedgerEntry[]> {
    return this.data.commissionLedger.filter((item) => {
      if (filter?.ownerId && item.ownerId !== filter.ownerId) return false;
      if (filter?.venueId && item.venueId !== filter.venueId) return false;
      return true;
    });
  }

  public async getSettlements(filter?: { ownerId?: string; venueId?: string }): Promise<SettlementRecord[]> {
    return this.data.settlements.filter((item) => {
      if (filter?.ownerId && item.ownerId !== filter.ownerId) return false;
      if (filter?.venueId && item.venueId !== filter.venueId) return false;
      return true;
    });
  }

  // =========================================================
  // ATOMIC WEBHOOK IDEMPOTENCY & AUDIT LOGS
  // =========================================================
  public async claimAndProcessWebhook(
    eventId: string,
    processor: (ctx: WebhookTxContext) => Promise<void>
  ): Promise<{ alreadyProcessed: boolean }> {
    if (this.data.processedWebhooks.includes(eventId) || this.inFlightWebhooks.has(eventId)) {
      return { alreadyProcessed: true };
    }

    // Reserve eventId synchronously before any async suspension so concurrent duplicates cannot both claim it
    this.inFlightWebhooks.add(eventId);
    const snapshot = JSON.stringify(this.data);

    const ctx: WebhookTxContext = {
      expireStaleHolds: async () => this.expireStaleHoldsSync(false),
      getBookingById: async (id: string) => this.data.bookings.find((b) => b.id === id),
      findBookingByRazorpayOrderId: async (orderId: string) =>
        this.data.bookings.find((b) => b.razorpayOrderId === orderId),
      findBookingByRazorpayPaymentId: async (paymentId: string) =>
        this.data.bookings.find((b) => b.razorpayPaymentId === paymentId),
      hasBlockingOverlap: async (booking: Booking) =>
        this.data.bookings.some(
          (b) =>
            b.id !== booking.id &&
            b.venueId === booking.venueId &&
            (b.resourceId || `res_default_${b.venueId}`) === (booking.resourceId || `res_default_${booking.venueId}`) &&
            this.isBlockingBooking(b, booking.date) &&
            booking.startHour < b.endHour &&
            booking.endHour > b.startHour
        ),
      saveBookingUpdates: async (booking: Booking) => {
        const idx = this.data.bookings.findIndex((b) => b.id === booking.id);
        if (idx >= 0) this.data.bookings[idx] = booking;
        return booking;
      },
      finalizeRefundRequest: async (input: FinalizeRefundInput) => this.finalizeRefundRequestSync(input, false),
      updateBookingStatus: async (bookingId, status, paymentStatus, actorId, refundDetails) =>
        this.updateBookingStatus(bookingId, status, paymentStatus, actorId, refundDetails),
    };

    try {
      await processor(ctx);
      if (!this.data.processedWebhooks.includes(eventId)) {
        this.data.processedWebhooks.push(eventId);
        if (this.data.processedWebhooks.length > 2000) {
          this.data.processedWebhooks = this.data.processedWebhooks.slice(-2000);
        }
      }
      this.saveSync();
      return { alreadyProcessed: false };
    } catch (err) {
      // Roll back in-memory mutation and allow retry if processing failed
      this.data = JSON.parse(snapshot);
      throw err;
    } finally {
      this.inFlightWebhooks.delete(eventId);
    }
  }

  public async recordAdminAudit(entry: Omit<AdminAuditLog, 'id' | 'createdAt'>): Promise<AdminAuditLog> {
    const log: AdminAuditLog = {
      ...entry,
      id: `aud_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      createdAt: new Date().toISOString(),
    };
    this.data.adminAuditLogs.unshift(log);
    if (this.data.adminAuditLogs.length > 500) {
      this.data.adminAuditLogs = this.data.adminAuditLogs.slice(0, 500);
    }
    this.saveSync();
    return log;
  }

  public async getAdminAuditLogs(limit: number = 100): Promise<AdminAuditLog[]> {
    return this.data.adminAuditLogs.slice(0, limit);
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
    this.expireStaleHoldsSync(false);
    const venue = this.data.venues.find((v) => v.id === venueId);
    if (!venue || (venue.ownerId !== ownerId && !isAdmin)) return null;
    if (!Number.isInteger(startHour) || !Number.isInteger(hours) || hours < 1 || hours > 12) return null;
    if (startHour < venue.openHour || startHour + hours > venue.closeHour) return null;

    const resource = this.resolveResourceSync(venue, resourceId);
    if (!resource) return null;

    const endHour = startHour + hours;
    const existing = this.data.bookings.find(
      (b) =>
        b.venueId === venueId &&
        (b.resourceId || `res_default_${b.venueId}`) === resource.id &&
        this.isBlockingBooking(b, date) &&
        startHour < b.endHour &&
        endHour > b.startHour
    );
    if (existing) return null;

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

    this.data.bookings.push(booking);
    this.saveSync();
    return booking;
  }

  public async unblockSlot(
    venueId: string,
    ownerId: string,
    bookingId: string,
    isAdmin: boolean = false
  ): Promise<boolean> {
    const venue = this.data.venues.find((v) => v.id === venueId);
    if (!venue || (venue.ownerId !== ownerId && !isAdmin)) return false;

    const idx = this.data.bookings.findIndex(
      (b) => b.id === bookingId && b.venueId === venueId && b.isOwnerBlocked
    );
    if (idx === -1) return false;

    this.data.bookings.splice(idx, 1);
    this.saveSync();
    return true;
  }

  public async getBlockedSlots(
    venueId: string,
    ownerId: string,
    date?: string,
    isAdmin: boolean = false,
    resourceId?: string
  ): Promise<Booking[]> {
    const venue = this.data.venues.find((v) => v.id === venueId);
    if (!venue || (venue.ownerId !== ownerId && !isAdmin)) return [];

    return this.data.bookings.filter((b) => {
      const matchVenue = b.venueId === venueId && b.isOwnerBlocked && b.status === 'confirmed';
      if (!matchVenue) return false;
      if (resourceId && (b.resourceId || `res_default_${b.venueId}`) !== resourceId) return false;
      if (date) return b.date === date;
      return true;
    });
  }

  // =========================================================
  // REVIEWS & BACKUP/RESTORE
  // =========================================================
  public async getVenueReviews(venueId: string): Promise<Review[]> {
    return this.data.reviews.filter((r) => r.venueId === venueId);
  }

  public async addReview(review: Review): Promise<Review> {
    this.data.reviews.push(review);
    const venueReviews = this.data.reviews.filter((r) => r.venueId === review.venueId);
    const avg = venueReviews.reduce((sum, r) => sum + r.rating, 0) / venueReviews.length;
    const venue = this.data.venues.find((v) => v.id === review.venueId);
    if (venue) {
      venue.rating = parseFloat(avg.toFixed(1));
      venue.reviewCount = venueReviews.length;
    }
    this.saveSync();
    return review;
  }

  public async exportBackup(): Promise<any> {
    monitor.recordBackup();
    return {
      version: '2.0.0-json',
      exportedAt: new Date().toISOString(),
      platform: 'Book My Game — Kurnool',
      venues: this.data.venues.map((v) => ({
        ...v,
        governmentIdNumber: maskSensitiveIdentifier(v.governmentIdNumber),
        bankAccountNumber: maskSensitiveIdentifier(v.bankAccountNumber),
        bankIfsc: maskSensitiveIdentifier(v.bankIfsc),
        ownershipDocProof: v.ownershipDocProof ? '[REDACTED_DOCUMENT]' : '',
      })),
      resources: this.data.resources,
      bookings: this.data.bookings.map(({ guestAccessTokenHash: _gth, guestAccessToken: _gt, ...b }) => b),
      sports: this.data.sports,
      reviews: this.data.reviews,
      commissionLedger: this.data.commissionLedger,
      settlements: this.data.settlements,
      adminAuditLogs: this.data.adminAuditLogs.map(({ ipAddress: _ip, ...rest }) => rest),
      loginLogs: this.data.loginLogs.map(({ ipAddress: _ip, userAgent: _ua, googleId: _gid, ...rest }) => rest),
      processedWebhooks: this.data.processedWebhooks,
      users: this.data.users.map(({ passwordHash: _pw, googleId: _gid, ...safeUser }) => safeUser),
    };
  }

  public async restoreBackup(imported: any): Promise<boolean> {
    if (!imported || (!Array.isArray(imported.venues) && !Array.isArray(imported.bookings) && !Array.isArray(imported.users))) {
      return false;
    }

    const dummyIds = new Set(['ven_1', 'ven_2', 'ven_3', 'ven_4', 'ven_5']);

    if (Array.isArray(imported.venues)) {
      for (const v of imported.venues) {
        if (v?.id && !dummyIds.has(v.id) && !this.data.venues.some((ev) => ev.id === v.id)) {
          this.data.venues.push(v);
        }
      }
    }
    if (Array.isArray(imported.resources)) {
      for (const r of imported.resources) {
        if (r?.id && r.venueId && !dummyIds.has(r.venueId) && !this.data.resources.some((er) => er.id === r.id)) {
          this.data.resources.push(r);
        }
      }
    }
    for (const v of this.data.venues) {
      this.ensureDefaultResourceSync(v);
    }
    if (Array.isArray(imported.bookings)) {
      for (const b of imported.bookings) {
        if (b?.id && !dummyIds.has(b.venueId) && !this.data.bookings.some((eb) => eb.id === b.id)) {
          this.data.bookings.push(b);
        }
      }
    }
    if (Array.isArray(imported.reviews)) {
      for (const r of imported.reviews) {
        if (r?.id && !dummyIds.has(r.venueId) && !this.data.reviews.some((er) => er.id === r.id)) {
          this.data.reviews.push(r);
        }
      }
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

    this.saveSync();
    monitor.recordBackup();
    return true;
  }

  public async exportEncryptedRecoveryBackup(passphrase?: string): Promise<EncryptedRecoveryEnvelope> {
    monitor.recordBackup();
    const now = Date.now();
    const activeRevoked: Record<string, number> = {};
    for (const [jti, exp] of Object.entries(this.data.revokedTokens || {})) {
      if (exp > now) activeRevoked[jti] = exp;
    }
    const rawSnapshot = {
      version: '3.0.0-full-recovery-json',
      exportedAt: new Date().toISOString(),
      platform: 'Book My Game — Kurnool',
      users: this.data.users,
      loginLogs: this.data.loginLogs,
      sports: this.data.sports,
      venues: this.data.venues,
      resources: this.data.resources,
      bookings: this.data.bookings,
      reviews: this.data.reviews,
      commissionLedger: this.data.commissionLedger,
      settlements: this.data.settlements,
      adminAuditLogs: this.data.adminAuditLogs,
      manualRefundAudits: this.data.manualRefundAudits,
      processedWebhooks: this.data.processedWebhooks,
      revokedTokens: activeRevoked,
    };
    return encryptRecoveryPayload(rawSnapshot, passphrase);
  }

  public async restoreEncryptedRecoveryBackup(
    envelope: EncryptedRecoveryEnvelope,
    passphrase?: string
  ): Promise<boolean> {
    const recovered = decryptRecoveryPayload<DatabaseSchema & { revokedTokens?: Record<string, number> }>(
      envelope,
      passphrase
    );
    if (!recovered || !Array.isArray(recovered.users) || !Array.isArray(recovered.venues) || !Array.isArray(recovered.bookings)) {
      return false;
    }
    this.data = {
      users: recovered.users,
      loginLogs: Array.isArray(recovered.loginLogs) ? recovered.loginLogs : [],
      sports: Array.isArray(recovered.sports) && recovered.sports.length > 0 ? recovered.sports : [...INITIAL_SPORTS],
      venues: recovered.venues,
      resources: Array.isArray((recovered as any).resources) ? (recovered as any).resources : [],
      bookings: recovered.bookings,
      reviews: Array.isArray(recovered.reviews) ? recovered.reviews : [],
      commissionLedger: Array.isArray(recovered.commissionLedger) ? recovered.commissionLedger : [],
      settlements: Array.isArray(recovered.settlements) ? recovered.settlements : [],
      adminAuditLogs: Array.isArray(recovered.adminAuditLogs) ? recovered.adminAuditLogs : [],
      manualRefundAudits: Array.isArray(recovered.manualRefundAudits) ? recovered.manualRefundAudits : [],
      processedWebhooks: Array.isArray(recovered.processedWebhooks) ? recovered.processedWebhooks : [],
      revokedTokens: recovered.revokedTokens && typeof recovered.revokedTokens === 'object' ? recovered.revokedTokens : {},
    };
    for (const v of this.data.venues) {
      this.ensureDefaultResourceSync(v);
    }
    this.saveSync();
    monitor.recordBackup();
    return true;
  }
}
