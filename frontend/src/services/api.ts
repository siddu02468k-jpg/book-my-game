import { User, Sport, Venue, VenueResource, SlotAvailability, Booking, BackendHealth, SavedAccount } from '../types';

const TOKEN_KEY = 'bmg_auth_token';
const USER_KEY = 'bmg_user_profile';
const SAVED_ACCOUNTS_KEY = 'bmg_saved_accounts';
const API_URL_KEY = 'bmg_custom_api_url';

export const getDefaultApiUrl = (): string => {
  // In production (Render, custom domain), always use relative URL so calls hit the same server
  if (typeof window !== 'undefined' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    return '';
  }

  const custom = localStorage.getItem(API_URL_KEY);
  if (custom) return custom;

  if (import.meta.env.VITE_API_URL) {
    return import.meta.env.VITE_API_URL;
  }

  return 'http://localhost:5000';
};

class ApiService {
  private baseUrl = getDefaultApiUrl();

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  public setBaseUrl(url: string): void {
    this.baseUrl = url.trim().replace(/\/$/, '');
    localStorage.setItem(API_URL_KEY, this.baseUrl);
  }

  public getToken(): string | null {
    return localStorage.getItem(TOKEN_KEY);
  }

  public setToken(token: string | null): void {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  }

  public getStoredUser(): User | null {
    const raw = localStorage.getItem(USER_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  public setStoredUser(user: User | null): void {
    if (user) {
      localStorage.setItem(USER_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(USER_KEY);
    }
  }

  public getSavedAccounts(): SavedAccount[] {
    const raw = localStorage.getItem(SAVED_ACCOUNTS_KEY);
    if (!raw) return [];
    try {
      const list = JSON.parse(raw);
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  public saveToSavedAccounts(user: User): void {
    if (!user || !user.email) return;
    const accounts = this.getSavedAccounts().filter(a => a.email.toLowerCase() !== user.email.toLowerCase());
    const newEntry: SavedAccount = {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      avatarUrl: user.avatarUrl,
      authProvider: user.authProvider || 'local',
      emailVerified: user.emailVerified ?? true,
      lastLogin: new Date().toISOString()
    };
    // Keep up to 6 recently logged in accounts
    const updated = [newEntry, ...accounts].slice(0, 6);
    localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(updated));
  }

  public removeSavedAccount(email: string): void {
    const accounts = this.getSavedAccounts().filter(a => a.email.toLowerCase() !== email.toLowerCase());
    localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(accounts));
  }

  public clearSavedAccounts(): void {
    localStorage.removeItem(SAVED_ACCOUNTS_KEY);
  }

  public async verifySession(): Promise<User | null> {
    const token = this.getToken();
    if (!token) {
      this.setStoredUser(null);
      return null;
    }

    try {
      const res = await this.request<{ success: boolean; data: User }>('/api/auth/me');
      if (res && res.data) {
        this.setStoredUser(res.data);
        this.saveToSavedAccounts(res.data);
        return res.data;
      }
      return null;
    } catch (err) {
      console.warn('Session verification failed, resetting expired token:', err);
      this.logout();
      return null;
    }
  }

  private async request<T = any>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const token = this.getToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    };

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const url = `${this.baseUrl}${endpoint}`;
    
    try {
      const response = await fetch(url, {
        ...options,
        headers,
      });

      const json = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(json.error || `HTTP error! status: ${response.status}`);
      }

      return json;
    } catch (err: any) {
      console.error(`API Request Failed [${endpoint}]:`, err);
      throw err;
    }
  }

  // Health
  public async checkHealth(): Promise<BackendHealth> {
    try {
      const res = await this.request<any>('/api/health');
      return {
        status: 'online',
        platform: res.platform,
        uptime: res.uptime,
        stats: res.stats,
      };
    } catch {
      return { status: 'offline' };
    }
  }

  // Auth (Official Google Sign-In)
  public async getAuthConfig(): Promise<{ googleClientId: string; googleConfigured: boolean }> {
    const res = await this.request<{
      success: boolean;
      data: { googleClientId: string; googleConfigured: boolean };
    }>('/api/auth/config');
    return res.data;
  }

  public async googleSignIn(credential: string, role: 'player' | 'owner' = 'player'): Promise<User> {
    const res = await this.request<any>('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify({ credential, role }),
    });

    this.setToken(res.data.token);
    this.setStoredUser(res.data.user);
    this.saveToSavedAccounts(res.data.user);
    return res.data.user;
  }

  public logout(): void {
    const token = this.getToken();
    if (token) {
      fetch(`${this.baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    this.setToken(null);
    this.setStoredUser(null);
  }

  // Venues & Sports
  public async getSports(): Promise<Sport[]> {
    const res = await this.request<{ success: boolean; data: Sport[] }>('/api/venues/sports/list');
    return res.data;
  }

  public async getAreas(): Promise<string[]> {
    const res = await this.request<{ success: boolean; data: string[] }>('/api/venues/areas/list');
    return res.data;
  }

  public async getVenues(filters?: { sport?: string; area?: string; search?: string; sort?: string }): Promise<Venue[]> {
    const params = new URLSearchParams();
    if (filters?.sport) params.append('sport', filters.sport);
    if (filters?.area) params.append('area', filters.area);
    if (filters?.search) params.append('search', filters.search);
    if (filters?.sort) params.append('sort', filters.sort);

    const query = params.toString() ? `?${params.toString()}` : '';
    const res = await this.request<{ success: boolean; data: Venue[] }>(`/api/venues${query}`);
    return res.data;
  }

  public async getVenueBySlug(slug: string): Promise<Venue> {
    const res = await this.request<{ success: boolean; data: Venue }>(`/api/venues/${slug}`);
    return res.data;
  }

  public async getVenueResources(venueId: string, includeUnavailable: boolean = true): Promise<VenueResource[]> {
    const res = await this.request<{ success: boolean; data: VenueResource[] }>(
      `/api/venues/${venueId}/resources?includeUnavailable=${includeUnavailable}`
    );
    return res.data;
  }

  public async getVenueSlots(
    venueId: string,
    date: string,
    resourceId?: string,
    withLights?: boolean
  ): Promise<SlotAvailability[]> {
    const params = new URLSearchParams({ date });
    if (resourceId) params.set('resourceId', resourceId);
    if (withLights !== undefined) params.set('withLights', String(withLights));
    const res = await this.request<{ success: boolean; data: SlotAvailability[] }>(
      `/api/venues/${venueId}/slots?${params.toString()}`
    );
    return res.data;
  }

  // Bookings
  public async createBooking(data: {
    venueId: string;
    resourceId?: string;
    sportSlug: string;
    date: string;
    startHour: number;
    hours: number;
    playerName: string;
    playerPhone: string;
    playersCount: number;
    withLights?: boolean;
    paymentMethod?: 'pay_at_venue' | 'upi' | 'razorpay';
    notes?: string;
  }): Promise<Booking> {
    const res = await this.request<{ success: boolean; message: string; data: Booking }>('/api/bookings', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  }

  public async getMyBookings(): Promise<Booking[]> {
    const res = await this.request<{ success: boolean; data: Booking[] }>('/api/bookings/my');
    return res.data;
  }

  public async cancelBooking(id: string): Promise<Booking> {
    const res = await this.request<{ success: boolean; message: string; data: Booking }>(`/api/bookings/${id}/cancel`, {
      method: 'PUT',
    });
    return res.data;
  }

  // Owner Operations
  public async getOwnerVenues(): Promise<Venue[]> {
    const res = await this.request<{ success: boolean; data: Venue[] }>('/api/owner/venues');
    return res.data;
  }

  public async addOwnerVenue(venueData: any): Promise<{ venue: Venue; message: string }> {
    const res = await this.request<{ success: boolean; message: string; data: Venue }>('/api/owner/venues', {
      method: 'POST',
      body: JSON.stringify(venueData),
    });
    return { venue: res.data, message: res.message };
  }

  public async updateOwnerVenue(venueId: string, venueData: any): Promise<{ venue: Venue; message: string }> {
    const res = await this.request<{ success: boolean; message: string; data: Venue }>(`/api/owner/venues/${venueId}`, {
      method: 'PUT',
      body: JSON.stringify(venueData),
    });
    return { venue: res.data, message: res.message };
  }

  public async deleteOwnerVenue(venueId: string): Promise<{ success: boolean; message: string }> {
    return await this.request(`/api/owner/venues/${venueId}`, {
      method: 'DELETE',
    });
  }

  public async confirmOwnerUpiPayment(bookingId: string): Promise<{ success: boolean; message: string; data: Booking }> {
    return await this.request(`/api/owner/bookings/${bookingId}/confirm-payment`, {
      method: 'PUT',
    });
  }

  public async getOwnerCommissionReport(): Promise<any> {
    const res = await this.request<{ success: boolean; data: any }>('/api/owner/commission-report');
    return res.data;
  }

  public async toggleVenueActive(venueId: string): Promise<Venue> {
    const res = await this.request<{ success: boolean; data: Venue }>(`/api/owner/venues/${venueId}/toggle`, {
      method: 'PUT',
    });
    return res.data;
  }

  public async updateVenueUpi(venueId: string, upiId: string): Promise<Venue> {
    const res = await this.request<{ success: boolean; data: Venue }>(`/api/owner/venues/${venueId}/upi`, {
      method: 'PUT',
      body: JSON.stringify({ upiId }),
    });
    return res.data;
  }

  public async settleCommission(venueId: string, amount: number, ref?: string): Promise<{ success: boolean; message: string; data: Venue }> {
    return await this.request(`/api/owner/venues/${venueId}/settle-commission`, {
      method: 'POST',
      body: JSON.stringify({ amount, ref }),
    });
  }

  public async blockSlot(
    venueId: string,
    date: string,
    startHour: number,
    hours: number = 1,
    reason: string = 'Walk-in Cash Booking',
    resourceId?: string
  ): Promise<any> {
    return await this.request(`/api/owner/venues/${venueId}/block-slot`, {
      method: 'POST',
      body: JSON.stringify({ date, startHour, hours, reason, ...(resourceId ? { resourceId } : {}) }),
    });
  }

  public async unblockSlot(venueId: string, bookingId: string): Promise<any> {
    return await this.request(`/api/owner/venues/${venueId}/unblock-slot`, {
      method: 'POST',
      body: JSON.stringify({ bookingId }),
    });
  }

  public async getBlockedSlots(venueId: string, date?: string, resourceId?: string): Promise<Booking[]> {
    const params = new URLSearchParams();
    if (date) params.set('date', date);
    if (resourceId) params.set('resourceId', resourceId);
    const query = params.toString() ? `?${params.toString()}` : '';
    const res = await this.request<{ success: boolean; data: Booking[] }>(`/api/owner/venues/${venueId}/blocked-slots${query}`);
    return res.data;
  }

  // Owner Multi-Resource CRUD
  public async getOwnerVenueResources(venueId: string): Promise<VenueResource[]> {
    const res = await this.request<{ success: boolean; data: VenueResource[] }>(`/api/owner/venues/${venueId}/resources`);
    return res.data;
  }

  public async createOwnerResource(
    venueId: string,
    data: {
      name: string;
      sportSlug?: string;
      pricePerHour: number;
      weekendPricePerHour?: number;
      withLightsPricePerHour?: number;
      weekendWithLightsPricePerHour?: number;
    }
  ): Promise<{ success: boolean; message: string; data: VenueResource }> {
    return await this.request(`/api/owner/venues/${venueId}/resources`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  public async updateOwnerResource(
    venueId: string,
    resourceId: string,
    updates: Partial<VenueResource>
  ): Promise<{ success: boolean; message: string; data: VenueResource }> {
    return await this.request(`/api/owner/venues/${venueId}/resources/${resourceId}`, {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
  }

  public async toggleOwnerResource(
    venueId: string,
    resourceId: string
  ): Promise<{ success: boolean; message: string; data: VenueResource }> {
    return await this.request(`/api/owner/venues/${venueId}/resources/${resourceId}/toggle`, {
      method: 'PUT',
    });
  }

  public async setResourceMaintenance(
    venueId: string,
    resourceId: string,
    payload: {
      enabled?: boolean;
      reason?: string;
      date?: string;
      startHour?: number;
      endHour?: number;
      clearWindows?: boolean;
      removeWindowId?: string;
    }
  ): Promise<{ success: boolean; message: string; data: VenueResource }> {
    return await this.request(`/api/owner/venues/${venueId}/resources/${resourceId}/maintenance`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  public async deleteOwnerResource(venueId: string, resourceId: string): Promise<{ success: boolean; message: string }> {
    return await this.request(`/api/owner/venues/${venueId}/resources/${resourceId}`, {
      method: 'DELETE',
    });
  }

  public async getAdminVenues(): Promise<Venue[]> {
    const res = await this.request<{ success: boolean; data: Venue[] }>('/api/admin/venues');
    return res.data;
  }

  public async verifyVenueByAdmin(venueId: string, status: 'verified' | 'under_review' | 'rejected'): Promise<Venue> {
    const res = await this.request<{ success: boolean; data: Venue }>(`/api/admin/venues/${venueId}/verify`, {
      method: 'PUT',
      body: JSON.stringify({ status })
    });
    return res.data;
  }

  public async getAdminOverview(): Promise<any> {
    const res = await this.request<{ success: boolean; data: any }>('/api/admin/overview');
    return res.data;
  }

  public async toggleAdminVenueActive(venueId: string): Promise<{ success: boolean; message: string; data: Venue }> {
    return await this.request(`/api/admin/venues/${venueId}/toggle-active`, { method: 'PUT' });
  }

  public async toggleAdminVenueFeatured(venueId: string): Promise<{ success: boolean; message: string; data: Venue }> {
    return await this.request(`/api/admin/venues/${venueId}/toggle-featured`, { method: 'PUT' });
  }

  public async settleAdminVenueCommission(venueId: string, amount: number, ref?: string): Promise<{ success: boolean; message: string; data: Venue }> {
    return await this.request(`/api/admin/venues/${venueId}/settle-commission`, {
      method: 'POST',
      body: JSON.stringify({ amount, ref }),
    });
  }

  public async deleteAdminVenue(venueId: string): Promise<{ success: boolean; message: string }> {
    return await this.request(`/api/admin/venues/${venueId}`, { method: 'DELETE' });
  }

  public async getAdminBookings(): Promise<Booking[]> {
    const res = await this.request<{ success: boolean; data: Booking[] }>('/api/admin/bookings');
    return res.data;
  }

  public async updateAdminBookingStatus(
    bookingId: string,
    status: 'confirmed' | 'completed' | 'cancelled',
    paymentStatus?: 'unpaid' | 'paid'
  ): Promise<Booking> {
    const res = await this.request<{ success: boolean; data: Booking }>(`/api/admin/bookings/${bookingId}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status, paymentStatus }),
    });
    return res.data;
  }

  public async getAdminUsers(): Promise<User[]> {
    const res = await this.request<{ success: boolean; data: User[] }>('/api/admin/users');
    return res.data;
  }

  public async updateAdminUserRole(userId: string, role: 'player' | 'owner' | 'admin'): Promise<{ success: boolean; message: string; data: User }> {
    return await this.request(`/api/admin/users/${userId}/role`, {
      method: 'PUT',
      body: JSON.stringify({ role }),
    });
  }

  public async getAdminLoginLogs(): Promise<any[]> {
    const res = await this.request<{ success: boolean; data: any[] }>('/api/admin/login-logs');
    return res.data;
  }

  public async confirmAdminBookingPayment(bookingId: string, approved: boolean): Promise<{ success: boolean; message: string; data: Booking }> {
    return await this.request(`/api/admin/bookings/${bookingId}/confirm-payment`, {
      method: 'PUT',
      body: JSON.stringify({ approved }),
    });
  }

  public async getAdminCommissionsReport(): Promise<any> {
    const res = await this.request<{ success: boolean; data: any }>('/api/admin/commissions');
    return res.data;
  }

  public async getAdminAuditLogs(): Promise<any[]> {
    const res = await this.request<{ success: boolean; data: any[] }>('/api/admin/audit-logs');
    return res.data;
  }

  public async getAdminSports(): Promise<Sport[]> {
    const res = await this.request<{ success: boolean; data: Sport[] }>('/api/admin/sports');
    return res.data;
  }

  public async toggleAdminSport(sportId: string): Promise<{ success: boolean; message: string; data: Sport }> {
    return await this.request(`/api/admin/sports/${sportId}/toggle`, { method: 'PUT' });
  }

  public async getOwnerBookings(): Promise<Booking[]> {
    const res = await this.request<{ success: boolean; data: Booking[] }>('/api/owner/bookings');
    return res.data;
  }

  public async updateBookingStatus(id: string, status: 'confirmed' | 'completed' | 'cancelled', paymentStatus?: 'unpaid' | 'paid'): Promise<Booking> {
    const res = await this.request<{ success: boolean; data: Booking }>(`/api/owner/bookings/${id}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status, paymentStatus }),
    });
    return res.data;
  }

  public async verifyPass(bookingRef: string): Promise<{ success: boolean; message: string; data: Booking }> {
    return await this.request('/api/owner/verify-pass', {
      method: 'POST',
      body: JSON.stringify({ bookingRef }),
    });
  }

  public async becomeOwner(): Promise<User> {
    const res = await this.request<{ success: boolean; data: User }>('/api/owner/become', {
      method: 'POST',
    });
    this.setStoredUser(res.data);
    this.saveToSavedAccounts(res.data);
    return res.data;
  }

  public async exportBackup(): Promise<any> {
    const res = await this.request<{ success: boolean; data: any }>('/api/owner/backup/export');
    return res.data;
  }

  public async restoreBackup(backupData: any): Promise<{ success: boolean; message: string }> {
    return await this.request('/api/owner/backup/restore', {
      method: 'POST',
      body: JSON.stringify({ backupData })
    });
  }

  public async getSystemHealth(): Promise<any> {
    const res = await this.request<{ success: boolean; data: any }>('/api/owner/system-health');
    return res.data;
  }

  // Payments
  public async getPaymentConfig(): Promise<{
    razorpayKeyId?: string;
    razorpayConfigured?: boolean;
    directUpiAvailable?: boolean;
    defaultUpiId?: string;
  }> {
    try {
      const res = await this.request('/api/payments/config');
      return res;
    } catch {
      return { razorpayKeyId: '', razorpayConfigured: false, directUpiAvailable: true, defaultUpiId: 'bookmygame@upi' };
    }
  }

  public async createPaymentOrder(bookingId: string, bookingAccessToken?: string): Promise<any> {
    return await this.request('/api/payments/create-order', {
      method: 'POST',
      headers: bookingAccessToken ? { 'X-Booking-Access-Token': bookingAccessToken } : undefined,
      body: JSON.stringify({ bookingId, bookingAccessToken }),
    });
  }

  public async submitDirectUpiUtr(
    bookingId: string,
    utrNumber: string,
    bookingAccessToken?: string
  ): Promise<{ success: boolean; message: string; data: Booking }> {
    return await this.request('/api/payments/submit-upi', {
      method: 'POST',
      headers: bookingAccessToken ? { 'X-Booking-Access-Token': bookingAccessToken } : undefined,
      body: JSON.stringify({ bookingId, utrNumber, bookingAccessToken }),
    });
  }

  public async verifyPayment(
    bookingId: string,
    payload: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string },
    bookingAccessToken?: string
  ): Promise<Booking> {
    const res = await this.request<{ success: boolean; data: Booking }>('/api/payments/verify', {
      method: 'POST',
      headers: bookingAccessToken ? { 'X-Booking-Access-Token': bookingAccessToken } : undefined,
      body: JSON.stringify({ bookingId, bookingAccessToken, ...payload }),
    });
    return res.data;
  }

  public async refundBookingPayment(
    bookingId: string,
    confirmManualUpiRefund: boolean = false,
    options?: { amount?: number; requestId?: string; reference?: string }
  ): Promise<{ success: boolean; message: string; data: Booking }> {
    const endpoint = confirmManualUpiRefund ? '/api/payments/refund/confirm-manual' : '/api/payments/refund';
    return await this.request(endpoint, {
      method: 'POST',
      body: JSON.stringify({
        bookingId,
        ...(options?.amount !== undefined ? { amount: options.amount } : {}),
        ...(options?.requestId ? { requestId: options.requestId } : {}),
        ...(options?.reference ? { reference: options.reference } : {}),
      }),
    });
  }

  // Reviews
  public async addReview(venueId: string, rating: number, comment: string, authorName?: string): Promise<any> {
    return await this.request(`/api/venues/${venueId}/reviews`, {
      method: 'POST',
      body: JSON.stringify({ rating, comment, authorName }),
    });
  }
}

export const api = new ApiService();
