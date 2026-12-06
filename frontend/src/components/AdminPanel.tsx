import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  Building2,
  CalendarCheck,
  Users,
  Activity,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Clock,
  Trash2,
  Star,
  Power,
  IndianRupee,
  Download,
  Eye,
  X,
  Search,
  Sparkles,
} from 'lucide-react';
import { api } from '../services/api';
import { User, Venue, Booking, Sport } from '../types';
import { triggerHaptic } from '../utils/device';

interface AdminPanelProps {
  user: User | null;
  onRefreshPublicData: () => void;
  onNotify: (type: 'success' | 'error' | 'info', title: string, message: string) => void;
}

type AdminSection = 'overview' | 'venues' | 'bookings' | 'users' | 'logs';

export const AdminPanel: React.FC<AdminPanelProps> = ({
  user,
  onRefreshPublicData,
  onNotify,
}) => {
  const [section, setSection] = useState<AdminSection>('overview');
  const [loading, setLoading] = useState<boolean>(true);
  const [overview, setOverview] = useState<any>(null);
  const [venues, setVenues] = useState<Venue[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [loginLogs, setLoginLogs] = useState<any[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [commissionReport, setCommissionReport] = useState<any>(null);
  const [sports, setSports] = useState<Sport[]>([]);

  const [venueFilter, setVenueFilter] = useState<'all' | 'pending' | 'verified' | 'rejected'>('all');
  const [bookingFilter, setBookingFilter] = useState<'all' | 'confirmed' | 'completed' | 'cancelled'>('all');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [proofPreview, setProofPreview] = useState<{ title: string; image: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadAllAdminData = async () => {
    try {
      setLoading(true);
      const [ov, vList, bList, uList, lList, sList, commData, audList] = await Promise.all([
        api.getAdminOverview(),
        api.getAdminVenues(),
        api.getAdminBookings(),
        api.getAdminUsers(),
        api.getAdminLoginLogs(),
        api.getAdminSports(),
        api.getAdminCommissionsReport(),
        api.getAdminAuditLogs(),
      ]);
      setOverview(ov);
      setVenues(vList);
      setBookings(bList);
      setUsers(uList);
      setLoginLogs(lList);
      setSports(sList);
      setCommissionReport(commData);
      setAuditLogs(audList);
    } catch (err: any) {
      onNotify('error', 'Admin Load Failed', err.message || 'Could not load admin dashboard data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (user?.isAdmin || user?.role === 'admin') {
      loadAllAdminData();
    }
  }, [user?.id, user?.role, user?.isAdmin]);

  const handleVerifyVenue = async (venue: Venue, status: 'verified' | 'under_review' | 'rejected') => {
    try {
      triggerHaptic('medium');
      setBusyId(venue.id);
      await api.verifyVenueByAdmin(venue.id, status);
      onNotify('success', 'Venue Updated', `${venue.name} marked as ${status.replace('_', ' ')}.`);
      await loadAllAdminData();
      onRefreshPublicData();
    } catch (err: any) {
      onNotify('error', 'Action Failed', err.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleActive = async (venue: Venue) => {
    try {
      triggerHaptic();
      setBusyId(venue.id);
      const res = await api.toggleAdminVenueActive(venue.id);
      onNotify('info', 'Visibility Changed', res.message);
      await loadAllAdminData();
      onRefreshPublicData();
    } catch (err: any) {
      onNotify('error', 'Action Failed', err.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleFeatured = async (venue: Venue) => {
    try {
      triggerHaptic();
      setBusyId(venue.id);
      const res = await api.toggleAdminVenueFeatured(venue.id);
      onNotify('info', 'Featured Updated', res.message);
      await loadAllAdminData();
      onRefreshPublicData();
    } catch (err: any) {
      onNotify('error', 'Action Failed', err.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleSettleCommission = async (venue: Venue) => {
    const refInput = window.prompt(
      `Enter unique Settlement UTR / Bank Reference ID for ${venue.name} (₹${venue.unpaidCommission || 0}):`
    );
    if (!refInput || refInput.trim().length < 4) return;
    try {
      triggerHaptic('heavy');
      setBusyId(venue.id);
      const res = await api.settleAdminVenueCommission(venue.id, venue.unpaidCommission || 0, refInput.trim());
      onNotify('success', 'Commission Settled', res.message);
      await loadAllAdminData();
      onRefreshPublicData();
    } catch (err: any) {
      onNotify('error', 'Action Failed', err.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmUpiPayment = async (booking: Booking, approved: boolean) => {
    try {
      triggerHaptic('medium');
      setBusyId(booking.id);
      const res = await api.confirmAdminBookingPayment(booking.id, approved);
      onNotify(approved ? 'success' : 'info', 'Payment Reviewed', res.message);
      await loadAllAdminData();
      onRefreshPublicData();
    } catch (err: any) {
      onNotify('error', 'Payment Action Failed', err.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteVenue = async (venue: Venue) => {
    if (!window.confirm(`Remove "${venue.name}" permanently from Book My Game?`)) return;
    try {
      triggerHaptic('heavy');
      setBusyId(venue.id);
      const res = await api.deleteAdminVenue(venue.id);
      onNotify('info', 'Venue Deleted', res.message);
      await loadAllAdminData();
      onRefreshPublicData();
    } catch (err: any) {
      onNotify('error', 'Delete Failed', err.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleBookingStatus = async (booking: Booking, status: 'confirmed' | 'completed' | 'cancelled') => {
    try {
      triggerHaptic();
      setBusyId(booking.id);
      await api.updateAdminBookingStatus(booking.id, status);
      onNotify('success', 'Booking Updated', `${booking.bookingRef} marked ${status}.`);
      await loadAllAdminData();
    } catch (err: any) {
      onNotify('error', 'Booking Update Failed', err.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleUserRoleChange = async (targetUser: User, role: 'player' | 'owner' | 'admin') => {
    try {
      triggerHaptic();
      setBusyId(targetUser.id);
      const res = await api.updateAdminUserRole(targetUser.id, role);
      onNotify('success', 'Role Updated', res.message);
      await loadAllAdminData();
    } catch (err: any) {
      onNotify('error', 'Role Update Failed', err.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleSport = async (sport: Sport) => {
    try {
      triggerHaptic();
      setBusyId(sport.id);
      const res = await api.toggleAdminSport(sport.id);
      onNotify('info', 'Sport Updated', res.message);
      await loadAllAdminData();
      onRefreshPublicData();
    } catch (err: any) {
      onNotify('error', 'Update Failed', err.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleExportBackup = async () => {
    try {
      triggerHaptic('medium');
      const data = await api.exportBackup();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `bookmygame-admin-backup-${new Date().toISOString().split('T')[0]}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify('success', 'Backup Downloaded', 'Full platform JSON snapshot exported.');
    } catch (err: any) {
      onNotify('error', 'Export Failed', err.message);
    }
  };

  const filteredVenues = venues.filter((v) => {
    const status = v.verificationStatus || (v.isVerified ? 'verified' : 'pending');
    const matchesStatus =
      venueFilter === 'all' ||
      (venueFilter === 'pending' && (status === 'pending' || status === 'under_review')) ||
      status === venueFilter;
    const q = searchTerm.trim().toLowerCase();
    const matchesSearch =
      !q ||
      v.name.toLowerCase().includes(q) ||
      v.area.toLowerCase().includes(q) ||
      (v.ownerFullName || '').toLowerCase().includes(q) ||
      (v.ownerPhone || '').includes(q);
    return matchesStatus && matchesSearch;
  });

  const filteredBookings = bookings.filter((b) => {
    const matchesStatus = bookingFilter === 'all' || b.status === bookingFilter;
    const q = searchTerm.trim().toLowerCase();
    const matchesSearch =
      !q ||
      b.bookingRef.toLowerCase().includes(q) ||
      b.venueName.toLowerCase().includes(q) ||
      b.playerName.toLowerCase().includes(q) ||
      b.playerPhone.includes(q);
    return matchesStatus && matchesSearch;
  });

  const navTabs: { id: AdminSection; label: string; icon: React.ElementType; badge?: number }[] = [
    { id: 'overview', label: 'Overview', icon: Activity },
    { id: 'venues', label: 'Turfs', icon: Building2, badge: overview?.venues?.pending || undefined },
    { id: 'bookings', label: 'Bookings', icon: CalendarCheck, badge: bookings.length || undefined },
    { id: 'users', label: 'Users', icon: Users, badge: users.length || undefined },
    { id: 'logs', label: 'Logs & Sports', icon: ShieldCheck },
  ];

  return (
    <div className="space-y-6 pb-20">
      {/* Header */}
      <div className="bg-gradient-to-r from-[#111c16] via-[#132219] to-[#0d1410] border border-sport-500/30 rounded-3xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xl">
        <div>
          <div className="inline-flex items-center space-x-1.5 text-[10px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 mb-2">
            <ShieldCheck className="w-3 h-3" />
            <span>Platform Super Admin</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-white uppercase tracking-tight">
            Book My Game Admin Panel
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Verify Kurnool turfs, manage bookings, monitor user logins &amp; control sports categories.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportBackup}
            className="px-3.5 py-2 rounded-xl bg-[#16201b] hover:bg-[#1e2d25] border border-[#1e2923] text-xs font-bold text-slate-200 flex items-center space-x-1.5 transition"
          >
            <Download className="w-3.5 h-3.5 text-sport-400" />
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            onClick={() => {
              triggerHaptic();
              loadAllAdminData();
            }}
            className="px-3.5 py-2 rounded-xl bg-sport-500 hover:bg-sport-400 text-black text-xs font-black flex items-center space-x-1.5 shadow-glow-sm transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Sub-Navigation Pills */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
        {navTabs.map((tab) => {
          const Icon = tab.icon;
          const active = section === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                triggerHaptic();
                setSection(tab.id);
              }}
              className={`px-4 py-2 rounded-xl text-xs font-extrabold whitespace-nowrap border flex items-center space-x-1.5 transition ${
                active
                  ? 'bg-sport-500 text-black border-sport-400 shadow-glow-sm'
                  : 'bg-[#111815] text-slate-300 border-[#1e2923] hover:border-sport-500/40'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
              {tab.badge !== undefined && tab.badge > 0 && (
                <span
                  className={`text-[10px] px-1.5 py-0.2 rounded-full font-black ${
                    active ? 'bg-black/20 text-black' : 'bg-[#1d2b24] text-sport-400'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Proof Image Modal */}
      {proofPreview && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#111815] border border-[#1e2923] rounded-2xl max-w-lg w-full p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black text-white">{proofPreview.title}</h3>
              <button
                onClick={() => setProofPreview(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-[#1a2620]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <img
              src={proofPreview.image}
              alt={proofPreview.title}
              className="w-full max-h-[70vh] object-contain rounded-xl bg-black"
            />
          </div>
        </div>
      )}

      {/* OVERVIEW SECTION */}
      {section === 'overview' && overview && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-4">
              <span className="text-[10px] font-bold uppercase text-slate-400">Total Users</span>
              <p className="text-2xl font-black text-white mt-1">{overview.users.total}</p>
              <p className="text-[11px] text-slate-400 mt-1">
                {overview.users.players} Players • {overview.users.owners} Owners
              </p>
            </div>

            <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-4">
              <span className="text-[10px] font-bold uppercase text-slate-400">Turfs &amp; Courts</span>
              <p className="text-2xl font-black text-sport-400 mt-1">{overview.venues.total}</p>
              <p className="text-[11px] text-slate-400 mt-1">
                {overview.venues.verified} Verified • {overview.venues.pending} Pending
              </p>
            </div>

            <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-4">
              <span className="text-[10px] font-bold uppercase text-slate-400">Total Bookings</span>
              <p className="text-2xl font-black text-white mt-1">{overview.bookings.total}</p>
              <p className="text-[11px] text-slate-400 mt-1">
                {overview.bookings.confirmed} Confirmed • {overview.bookings.completed} Done
              </p>
            </div>

            <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-4">
              <span className="text-[10px] font-bold uppercase text-slate-400">Booking Volume</span>
              <p className="text-2xl font-black text-emerald-400 mt-1">
                ₹{Number(overview.financials.totalBookingVolume || 0).toLocaleString('en-IN')}
              </p>
              <p className="text-[11px] text-amber-300 mt-1">
                Due Commission: ₹{Number(overview.financials.totalUnpaidCommission || 0).toLocaleString('en-IN')}
              </p>
            </div>
          </div>

          {/* Pending Turfs Alert */}
          {overview.venues.pending > 0 && (
            <div className="bg-amber-950/30 border border-amber-500/40 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center space-x-3">
                <Clock className="w-5 h-5 text-amber-400 flex-shrink-0" />
                <div>
                  <h4 className="text-xs font-black text-white uppercase">
                    {overview.venues.pending} Turf{overview.venues.pending > 1 ? 's' : ''} Waiting For Verification
                  </h4>
                  <p className="text-[11px] text-amber-200/80">
                    Review uploaded turf photos, Gov ID &amp; UPI before going live.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSection('venues');
                  setVenueFilter('pending');
                }}
                className="px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-black text-xs font-black whitespace-nowrap"
              >
                Review Pending Turfs
              </button>
            </div>
          )}

          {/* Server Health Snapshot */}
          <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-5 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
            <div>
              <span className="text-[10px] text-slate-500 uppercase font-bold block">API Status</span>
              <span className="text-sport-400 font-black uppercase mt-0.5 inline-block">
                {overview.system?.status || 'healthy'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 uppercase font-bold block">Uptime &amp; Requests</span>
              <span className="text-slate-200 font-bold mt-0.5 inline-block">
                {overview.system?.uptimeFormatted || 'Active'} ({overview.system?.totalRequests || 0} reqs)
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 uppercase font-bold block">Platform Commission Earned</span>
              <span className="text-emerald-400 font-black mt-0.5 inline-block">
                ₹{Number(overview.financials.totalCommissionEarned || 0).toLocaleString('en-IN')}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* VENUES & VERIFICATION SECTION */}
      {section === 'venues' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-2 sm:items-center justify-between">
            <div className="flex flex-wrap gap-1.5">
              {(['all', 'pending', 'verified', 'rejected'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setVenueFilter(f)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border capitalize transition ${
                    venueFilter === f
                      ? 'bg-sport-500 text-black border-sport-400'
                      : 'bg-[#111815] text-slate-400 border-[#1e2923] hover:text-white'
                  }`}
                >
                  {f === 'pending' ? 'Pending / Review' : f}
                </button>
              ))}
            </div>
            <div className="relative sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search turf, area, owner..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-xs text-white focus:outline-none focus:border-sport-500"
              />
            </div>
          </div>

          {filteredVenues.length === 0 ? (
            <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-8 text-center text-xs text-slate-400">
              No registered turfs match this filter yet.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredVenues.map((v) => {
                const status = v.verificationStatus || (v.isVerified ? 'verified' : 'pending');
                return (
                  <div
                    key={v.id}
                    className="bg-[#111815] border border-[#1e2923] rounded-2xl p-4 space-y-3"
                  >
                    <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                      <div className="flex items-start space-x-3">
                        {v.images?.[0] && (
                          <img
                            src={v.images[0]}
                            alt={v.name}
                            className="w-16 h-16 rounded-xl object-cover border border-[#1e2923] flex-shrink-0"
                          />
                        )}
                        <div className="space-y-1">
                          <div className="flex items-center flex-wrap gap-1.5">
                            <h3 className="text-sm font-black text-white">{v.name}</h3>
                            <span
                              className={`text-[10px] px-2 py-0.5 rounded-full font-black uppercase ${
                                status === 'verified'
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                  : status === 'rejected'
                                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                                  : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                              }`}
                            >
                              {status}
                            </span>
                            <span
                              className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${
                                v.isActive ? 'bg-sport-500/15 text-sport-400' : 'bg-slate-800 text-slate-400'
                              }`}
                            >
                              {v.isActive ? 'Live' : 'Paused'}
                            </span>
                            {v.isFeatured && (
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-400/20 text-amber-300 font-bold">
                                Featured
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-400">
                            {v.area}, {v.city} • ₹{v.pricePerHour}/hr • Sports: {v.sports.join(', ')}
                          </p>
                          <p className="text-[11px] text-slate-300">
                            Owner: <strong>{v.ownerFullName || 'N/A'}</strong> ({v.ownerPhone || 'No phone'}) • UPI:{' '}
                            <code className="text-sport-400">{v.ownerUpiId || 'Not set'}</code>
                          </p>
                          <p className="text-[11px] text-slate-400">
                            Gov ID: {v.governmentIdType || 'N/A'} ({v.governmentIdNumber || 'N/A'}) • Unpaid Fee: ₹
                            {v.unpaidCommission || 0}
                          </p>
                        </div>
                      </div>

                      {v.ownershipDocProof && (
                        <button
                          type="button"
                          onClick={() =>
                            setProofPreview({ title: `${v.name} — Ownership Proof`, image: v.ownershipDocProof! })
                          }
                          className="px-3 py-1.5 rounded-xl bg-[#16201b] hover:bg-[#1e2d25] border border-[#1e2923] text-xs font-bold text-slate-200 flex items-center space-x-1 self-start"
                        >
                          <Eye className="w-3.5 h-3.5 text-sport-400" />
                          <span>View Doc</span>
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2 pt-2 border-t border-[#1e2923]">
                      <button
                        type="button"
                        disabled={busyId === v.id}
                        onClick={() => handleVerifyVenue(v, 'verified')}
                        className="px-3 py-1.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30 text-xs font-bold flex items-center space-x-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Verify</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === v.id}
                        onClick={() => handleVerifyVenue(v, 'under_review')}
                        className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/30 text-xs font-bold flex items-center space-x-1"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        <span>Review</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === v.id}
                        onClick={() => handleVerifyVenue(v, 'rejected')}
                        className="px-3 py-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/30 text-xs font-bold flex items-center space-x-1"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Reject</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === v.id}
                        onClick={() => handleToggleActive(v)}
                        className="px-3 py-1.5 rounded-xl bg-[#16201b] hover:bg-[#1e2d25] text-slate-200 border border-[#1e2923] text-xs font-bold flex items-center space-x-1"
                      >
                        <Power className="w-3.5 h-3.5 text-sport-400" />
                        <span>{v.isActive ? 'Pause' : 'Activate'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === v.id}
                        onClick={() => handleToggleFeatured(v)}
                        className="px-3 py-1.5 rounded-xl bg-[#16201b] hover:bg-[#1e2d25] text-slate-200 border border-[#1e2923] text-xs font-bold flex items-center space-x-1"
                      >
                        <Star className="w-3.5 h-3.5 text-amber-400" />
                        <span>{v.isFeatured ? 'Unfeature' : 'Feature'}</span>
                      </button>
                      {(v.unpaidCommission || 0) > 0 && (
                        <button
                          type="button"
                          disabled={busyId === v.id}
                          onClick={() => handleSettleCommission(v)}
                          className="px-3 py-1.5 rounded-xl bg-sport-500 hover:bg-sport-400 text-black text-xs font-black flex items-center space-x-1"
                        >
                          <IndianRupee className="w-3.5 h-3.5" />
                          <span>Settle ₹{v.unpaidCommission}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyId === v.id}
                        onClick={() => handleDeleteVenue(v)}
                        className="px-3 py-1.5 rounded-xl bg-rose-950/50 hover:bg-rose-900/60 text-rose-300 border border-rose-800/50 text-xs font-bold flex items-center space-x-1 ml-auto"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* BOOKINGS SECTION */}
      {section === 'bookings' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-2 sm:items-center justify-between">
            <div className="flex flex-wrap gap-1.5">
              {(['all', 'confirmed', 'completed', 'cancelled'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setBookingFilter(f)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border capitalize transition ${
                    bookingFilter === f
                      ? 'bg-sport-500 text-black border-sport-400'
                      : 'bg-[#111815] text-slate-400 border-[#1e2923] hover:text-white'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
            <div className="relative sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search pass ref, player, venue..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-xs text-white focus:outline-none focus:border-sport-500"
              />
            </div>
          </div>

          {filteredBookings.length === 0 ? (
            <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-8 text-center text-xs text-slate-400">
              No bookings match this filter yet.
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredBookings.map((b) => (
                <div
                  key={b.id}
                  className="bg-[#111815] border border-[#1e2923] rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex items-center flex-wrap gap-2">
                      <span className="text-xs font-black text-sport-400 font-mono">{b.bookingRef}</span>
                      <span className="text-xs font-bold text-white">{b.venueName}</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#16201b] text-slate-300 border border-[#1e2923] uppercase font-bold">
                        {b.status}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400">
                      {b.date} • {b.startHour}:00–{b.endHour}:00 ({b.sportName}) • Player: {b.playerName} (
                      {b.playerPhone})
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Amount: <strong className="text-white">₹{b.amount}</strong> • Method:{' '}
                      {b.paymentMethod === 'upi' ? 'Direct UPI' : b.paymentMethod === 'razorpay' ? 'Razorpay' : 'Pay at Venue'} ({b.paymentStatus})
                      {b.utrReference ? ` • UTR: ${b.utrReference}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {b.paymentStatus === 'pending_verification' && b.status === 'confirmed' && (
                      <>
                        <button
                          type="button"
                          disabled={busyId === b.id}
                          onClick={() => handleConfirmUpiPayment(b, true)}
                          className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-400 hover:text-black text-amber-300 border border-amber-500/30 text-xs font-bold"
                        >
                          Verify UPI Paid
                        </button>
                        <button
                          type="button"
                          disabled={busyId === b.id}
                          onClick={() => handleConfirmUpiPayment(b, false)}
                          className="px-3 py-1.5 rounded-xl bg-rose-950/60 hover:bg-rose-900/70 text-rose-300 border border-rose-800/50 text-xs font-bold"
                        >
                          Reject UTR
                        </button>
                      </>
                    )}
                    {b.status === 'confirmed' && (
                      <>
                        <button
                          type="button"
                          disabled={busyId === b.id}
                          onClick={() => handleBookingStatus(b, 'completed')}
                          className="px-3 py-1.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30 text-xs font-bold"
                        >
                          Complete
                        </button>
                        <button
                          type="button"
                          disabled={busyId === b.id}
                          onClick={() => handleBookingStatus(b, 'cancelled')}
                          className="px-3 py-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/30 text-xs font-bold"
                        >
                          Cancel
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* USERS & ROLES SECTION */}
      {section === 'users' && (
        <div className="space-y-3">
          {users.map((u) => (
            <div
              key={u.id}
              className="bg-[#111815] border border-[#1e2923] rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-center space-x-3">
                {u.avatarUrl ? (
                  <img
                    src={u.avatarUrl}
                    alt={u.name}
                    className="w-10 h-10 rounded-full object-cover border border-sport-500/30"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-full bg-sport-500/15 text-sport-400 flex items-center justify-center font-black">
                    {u.name.charAt(0)}
                  </div>
                )}
                <div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <h4 className="text-xs font-black text-white">{u.name}</h4>
                    {u.emailVerified && (
                      <span className="text-[9px] px-1.5 py-0.5 rounded bg-sport-500/20 text-sport-400 font-bold">
                        Google Verified
                      </span>
                    )}
                    {u.isAdmin && (
                      <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-black uppercase">
                        Admin
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-400">{u.email}</p>
                  <p className="text-[10px] text-slate-500">
                    Logins: {u.loginCount || 0}
                    {u.lastLoginAt ? ` • Last login: ${new Date(u.lastLoginAt).toLocaleString()}` : ''}
                  </p>
                </div>
              </div>

              <div className="flex items-center space-x-2">
                <label className="text-[10px] uppercase font-bold text-slate-400">Role:</label>
                <select
                  value={u.role}
                  disabled={busyId === u.id}
                  onChange={(e) => handleUserRoleChange(u, e.target.value as 'player' | 'owner' | 'admin')}
                  className="bg-[#0a0f0d] border border-[#1e2923] text-xs font-bold text-white rounded-xl px-2.5 py-1.5 focus:outline-none focus:border-sport-500"
                >
                  <option value="player">Player</option>
                  <option value="owner">Turf Owner</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* LOGIN LOGS & SPORTS SECTION */}
      {section === 'logs' && (
        <div className="space-y-6">
          {/* Sports Categories */}
          <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-black text-white uppercase tracking-tight flex items-center space-x-2">
              <Sparkles className="w-4 h-4 text-sport-400" />
              <span>Sports Categories Control</span>
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {sports.map((sp) => (
                <div
                  key={sp.id}
                  className="p-3 rounded-xl bg-[#0a0f0d] border border-[#1e2923] flex items-center justify-between"
                >
                  <div className="flex items-center space-x-2">
                    <span className="text-lg">{sp.emoji}</span>
                    <div>
                      <p className="text-xs font-bold text-white">{sp.name}</p>
                      <p className="text-[10px] text-slate-500">{sp.slug}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busyId === sp.id}
                    onClick={() => handleToggleSport(sp)}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase border transition ${
                      sp.isActive
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                        : 'bg-slate-800 text-slate-400 border-slate-700'
                    }`}
                  >
                    {sp.isActive ? 'Visible' : 'Hidden'}
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* 5% Commission & Weekend Settlement Summary */}
          {commissionReport && (
            <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-black text-white uppercase tracking-tight">
                5% Commission Ledger &amp; Weekend Settlements
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-[#0a0f0d] border border-[#1e2923]">
                  <span className="text-[10px] font-bold uppercase text-slate-500 block">Weekend Paid Bookings</span>
                  <span className="text-lg font-black text-white">{commissionReport.weekendReport?.bookingsCount || 0}</span>
                </div>
                <div className="p-3 rounded-xl bg-[#0a0f0d] border border-[#1e2923]">
                  <span className="text-[10px] font-bold uppercase text-slate-500 block">Weekend Gross Volume</span>
                  <span className="text-lg font-black text-emerald-400">₹{commissionReport.weekendReport?.grossVolume || 0}</span>
                </div>
                <div className="p-3 rounded-xl bg-[#0a0f0d] border border-[#1e2923]">
                  <span className="text-[10px] font-bold uppercase text-slate-500 block">Weekend 5% Fee</span>
                  <span className="text-lg font-black text-amber-300">₹{commissionReport.weekendReport?.platformCommission || 0}</span>
                </div>
              </div>

              {Array.isArray(commissionReport.settlements) && commissionReport.settlements.length > 0 && (
                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                  {commissionReport.settlements.map((stl: any) => (
                    <div key={stl.id} className="p-2.5 rounded-xl bg-[#0a0f0d] border border-[#1e2923] flex items-center justify-between text-xs">
                      <span>
                        <strong className="text-white">{stl.venueName}</strong> • Ref <code className="text-sport-400">{stl.reference}</code>
                      </span>
                      <span className="text-emerald-400 font-bold">₹{stl.amount} ({new Date(stl.settledAt).toLocaleDateString()})</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Admin Action Audit Logs */}
          <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-black text-white uppercase tracking-tight">
              Administrator Audit Trail ({auditLogs.length})
            </h3>
            {auditLogs.length === 0 ? (
              <p className="text-xs text-slate-400">No admin actions recorded yet.</p>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {auditLogs.map((aud: any) => (
                  <div key={aud.id} className="p-3 rounded-xl bg-[#0a0f0d] border border-[#1e2923] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div>
                      <p className="font-bold text-white">
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 uppercase mr-1.5">{aud.action}</span>
                        {aud.details}
                      </p>
                      <p className="text-[10px] text-slate-500">By {aud.adminEmail} • IP: {aud.ipAddress || 'N/A'}</p>
                    </div>
                    <span className="text-[11px] text-slate-400">{new Date(aud.createdAt).toLocaleString()}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Login Audit Logs */}
          <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-black text-white uppercase tracking-tight">
              Verified Google Sign-In Audit Logs ({loginLogs.length})
            </h3>
            {loginLogs.length === 0 ? (
              <p className="text-xs text-slate-400">No recorded sign-ins yet.</p>
            ) : (
              <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                {loginLogs.map((log) => (
                  <div
                    key={log.id}
                    className="p-3 rounded-xl bg-[#0a0f0d] border border-[#1e2923] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <p className="font-bold text-white">
                        {log.email}{' '}
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-sport-500/15 text-sport-400 uppercase ml-1">
                          {log.role}
                        </span>
                      </p>
                      <p className="text-[10px] text-slate-500">
                        IP: {log.ipAddress || 'N/A'} • Google Verified: {log.verifiedByGoogle ? 'Yes' : 'No'}
                      </p>
                    </div>
                    <span className="text-[11px] text-slate-400">
                      {new Date(log.loggedInAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
