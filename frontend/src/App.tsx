import React, { useState, useEffect } from 'react';
import { Navbar } from './components/Navbar';
import { BottomNav, TabType } from './components/BottomNav';
import { LandingView } from './components/LandingView';
import { VenuesCatalogView } from './components/VenuesCatalogView';
import { MyBookingsView } from './components/MyBookingsView';
import { OwnerPortal } from './components/OwnerPortal';
import { AdminPanel } from './components/AdminPanel';
import { SlotBookingModal } from './components/SlotBookingModal';
import { AuthModal } from './components/AuthModal';
import { ProfileView } from './components/ProfileView';
import { NotFoundView } from './components/NotFoundView';
import { Breadcrumbs, BreadcrumbItem } from './components/Breadcrumbs';
import { ToastNotification, ToastMessage } from './components/ToastNotification';
import { Footer } from './components/Footer';
import { PolicyModal, PolicyType } from './components/PolicyModal';
import { PwaInstallBanner } from './components/PwaInstallBanner';
import { SplashScreen } from './components/SplashScreen';
import { User, Venue, Sport, Booking } from './types';
import { api } from './services/api';
import { initMobileStatusBar, triggerHaptic } from './utils/device';
import { updateSeoMeta } from './utils/seo';

export const App: React.FC = () => {
  const [currentTab, setCurrentTab] = useState<TabType>('home');
  const [user, setUser] = useState<User | null>(null);
  const [venues, setVenues] = useState<Venue[]>([]);
  const [sports, setSports] = useState<Sport[]>([]);
  const [areas, setAreas] = useState<string[]>([]);
  const [myBookings, setMyBookings] = useState<Booking[]>([]);
  const [ownerVenues, setOwnerVenues] = useState<Venue[]>([]);
  const [ownerBookings, setOwnerBookings] = useState<Booking[]>([]);

  // Filters
  const [selectedSport, setSelectedSport] = useState<string>('all');
  const [selectedArea, setSelectedArea] = useState<string>('all');
  const [sortBy, setSortBy] = useState<string>('rating');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Modals & UI States
  const [selectedVenue, setSelectedVenue] = useState<Venue | null>(null);
  const [isAuthOpen, setIsAuthOpen] = useState<boolean>(false);
  const [showSplash, setShowSplash] = useState<boolean>(true);
  const [loadingVenues, setLoadingVenues] = useState<boolean>(false);
  const [newBookingId, setNewBookingId] = useState<string | null>(null);

  // Feedback Toasts & Policy Modals
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [activePolicy, setActivePolicy] = useState<PolicyType>(null);

  const addToast = (type: 'success' | 'error' | 'info', title: string, message?: string) => {
    const newToast: ToastMessage = {
      id: `toast_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      type,
      title,
      message
    };
    setToasts(prev => [...prev.slice(-3), newToast]);
  };

  const removeToast = (id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  };

  // 1. Initial Launch
  useEffect(() => {
    // Purge any legacy dummy snapshot stored in the user's browser localStorage
    try {
      const snap = localStorage.getItem('bmg_dr_snapshot');
      if (snap && (snap.includes('ven_1') || snap.includes('Spartan Sports Arena'))) {
        localStorage.removeItem('bmg_dr_snapshot');
        localStorage.removeItem('bmg_dr_saved_at');
        localStorage.removeItem('bmg_dr_venues_count');
      }
    } catch {}

    initMobileStatusBar();
    // Immediate local state restore
    const localUser = api.getStoredUser();
    setUser(localUser);

    // Validate session with backend in background & fetch data
    initSessionAndData();
  }, []);

  const isOwner = user?.role === 'owner';
  const isAdmin = Boolean(user?.isAdmin || user?.role === 'admin');

  // 2. Hash Change & Direct Anchor Navigation
  useEffect(() => {
    const handleHashChange = () => {
      const raw = window.location.hash.replace('#', '').trim().toLowerCase();
      if (raw === 'owner') {
        const storedUser = api.getStoredUser();
        if (storedUser?.role === 'owner') {
          setCurrentTab('owner');
        } else {
          setCurrentTab('home');
          window.location.hash = '';
        }
      } else if (raw === 'admin') {
        const storedUser = api.getStoredUser();
        if (storedUser?.isAdmin || storedUser?.role === 'admin') {
          setCurrentTab('admin');
        } else {
          setCurrentTab('home');
          window.location.hash = '';
        }
      } else if (raw === 'venues' || raw === 'bookings' || raw === 'profile' || raw === 'home') {
        setCurrentTab(raw as TabType);
      } else if (raw === '404' || raw === 'notfound') {
        setCurrentTab('notfound');
      } else if (raw && !['top', ''].includes(raw)) {
        setCurrentTab('notfound');
      }
    };

    handleHashChange();
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // 3. Dynamic Unique SEO Metadata, Titles & Canonical Tags
  useEffect(() => {
    switch (currentTab) {
      case 'home':
        updateSeoMeta(
          'Book My Game — Kurnool Turf & Court Hourly Slot Reservations',
          'Reserve cricket turfs, pickleball turfs, football turfs, badminton courts, and swimming pools in Kurnool with instant live slots.',
          'https://bookmygame.kurnool.dev/'
        );
        break;
      case 'venues':
        updateSeoMeta(
          'Browse Sports Venues & Turfs in Kurnool | Book My Game',
          'Discover verified sports grounds, cricket turfs, pickleball turfs, and indoor badminton courts in Kurnool with live slots and real ground photos.',
          'https://bookmygame.kurnool.dev/#venues'
        );
        break;
      case 'bookings':
        updateSeoMeta(
          'My Match Passes & Bookings | Book My Game',
          'View your confirmed game slots and match pass QR code for turf check-in across Kurnool.',
          'https://bookmygame.kurnool.dev/#bookings'
        );
        break;
      case 'owner':
        updateSeoMeta(
          'Turf Owner Dashboard & Verification Portal | Book My Game',
          'Register and verify your Kurnool sports facility, upload original turf photos, set hourly rates, and receive direct player UPI payments.',
          'https://bookmygame.kurnool.dev/#owner'
        );
        break;
      case 'admin':
        updateSeoMeta(
          'Platform Admin Panel | Book My Game',
          'Super admin control center for turf verification, bookings, users, and sports categories.',
          'https://bookmygame.kurnool.dev/#admin'
        );
        break;
      case 'profile':
        updateSeoMeta(
          'Account & Player Settings | Book My Game',
          'Manage your verified player profile, Google credentials, and device login sessions.',
          'https://bookmygame.kurnool.dev/#profile'
        );
        break;
      case 'notfound':
        updateSeoMeta(
          '404 — Match Pitch Not Found | Book My Game',
          'The requested sports ground, slot, or page was not found on Book My Game Kurnool.',
          'https://bookmygame.kurnool.dev/#404'
        );
        break;
    }
  }, [currentTab]);

  const initSessionAndData = async () => {
    let resolvedUser = api.getStoredUser();
    try {
      const freshUser = await api.verifySession();
      if (freshUser) {
        resolvedUser = freshUser;
        setUser(freshUser);
      } else {
        resolvedUser = null;
        setUser(null);
      }
    } catch (err) {
      console.warn('Session verification check:', err);
    }
    await fetchInitialData(resolvedUser);
  };

  const handleLogout = () => {
    triggerHaptic();
    api.logout();
    setUser(null);
    setMyBookings([]);
    setOwnerVenues([]);
    setOwnerBookings([]);
    if (currentTab === 'owner' || currentTab === 'admin') {
      setCurrentTab('home');
      window.location.hash = '';
    }
    addToast('info', 'Signed Out', 'You have been safely signed out.');
  };

  const fetchInitialData = async (resolvedUser?: User | null) => {
    await Promise.all([
      fetchSportsAndAreas(),
      fetchVenues(),
      fetchMyBookings(),
      fetchOwnerData(resolvedUser)
    ]);
  };

  const fetchSportsAndAreas = async () => {
    try {
      const [sportsData, areasData] = await Promise.all([
        api.getSports(),
        api.getAreas()
      ]);
      setSports(sportsData);
      setAreas(areasData);
    } catch (err) {
      console.error('Failed to load sports/areas', err);
    }
  };

  const fetchVenues = async (customSport?: string, customArea?: string, customSort?: string, customSearch?: string) => {
    try {
      setLoadingVenues(true);
      const data = await api.getVenues({
        sport: customSport !== undefined ? customSport : selectedSport,
        area: customArea !== undefined ? customArea : selectedArea,
        sort: customSort !== undefined ? customSort : sortBy,
        search: customSearch !== undefined ? customSearch : searchQuery
      });
      setVenues(data);
    } catch (err: any) {
      console.error('Failed to load venues', err);
      addToast('error', 'Error loading venues', err.message || 'Please check your connection');
    } finally {
      setLoadingVenues(false);
    }
  };

  const fetchMyBookings = async () => {
    if (!api.getToken()) return;
    try {
      const data = await api.getMyBookings();
      setMyBookings(data);
    } catch {
      // Ignored for unauthenticated users
    }
  };

  const fetchOwnerData = async (targetUser?: User | null) => {
    const activeUser = targetUser !== undefined ? targetUser : user || api.getStoredUser();
    if (!api.getToken() || activeUser?.role !== 'owner') return;
    try {
      const [vData, bData] = await Promise.all([
        api.getOwnerVenues(),
        api.getOwnerBookings()
      ]);
      setOwnerVenues(vData);
      setOwnerBookings(bData);
    } catch {
      // Ignored for non-owner users
    }
  };

  // Filter actions
  const handleSelectSport = (sportSlug: string) => {
    setSelectedSport(sportSlug);
    setCurrentTab('venues');
    window.location.hash = 'venues';
    fetchVenues(sportSlug, selectedArea, sortBy, searchQuery);
  };

  const handleSelectArea = (area: string) => {
    setSelectedArea(area);
    fetchVenues(selectedSport, area, sortBy, searchQuery);
  };

  const handleSelectSort = (sort: string) => {
    setSortBy(sort);
    fetchVenues(selectedSport, selectedArea, sort, searchQuery);
  };

  const handleSearchExecute = () => {
    setCurrentTab('venues');
    window.location.hash = 'venues';
    fetchVenues(selectedSport, selectedArea, sortBy, searchQuery);
  };

  const handleResetFilters = () => {
    setSelectedSport('all');
    setSelectedArea('all');
    setSortBy('rating');
    setSearchQuery('');
    fetchVenues('all', 'all', 'rating', '');
  };

  const handleBookingSuccess = (booking: Booking) => {
    setNewBookingId(booking.id);
    setMyBookings(prev => [booking, ...prev]);
    fetchOwnerData();
    addToast(
      'success',
      'Match Slot Confirmed!',
      `Pass #${booking.bookingRef} issued. Pay ₹${booking.amount} directly at the venue.`
    );
  };

  const handleCancelBooking = async (id: string) => {
    try {
      await api.cancelBooking(id);
      setMyBookings(prev => prev.map(b => b.id === id ? { ...b, status: 'cancelled' } : b));
      fetchOwnerData();
      addToast('info', 'Booking Cancelled', 'Your reservation was successfully cancelled.');
    } catch (err: any) {
      addToast('error', 'Cancellation Failed', err.message || 'Could not cancel booking.');
    }
  };

  // Dynamic Breadcrumb Trail
  const getBreadcrumbs = (): BreadcrumbItem[] => {
    switch (currentTab) {
      case 'venues':
        return [{ label: 'Venues Catalog', active: true }];
      case 'bookings':
        return [{ label: 'My Bookings', active: true }];
      case 'owner':
        return [{ label: 'Turf Owner Console', active: true }];
      case 'admin':
        return [{ label: 'Admin Panel', active: true }];
      case 'profile':
        return [{ label: 'Profile & Settings', active: true }];
      case 'notfound':
        return [{ label: '404 Not Found', active: true }];
      default:
        return [];
    }
  };

  const handleTabNavigate = (tab: TabType) => {
    triggerHaptic();
    if (tab === 'owner' && user?.role !== 'owner') {
      setCurrentTab('home');
      window.location.hash = '';
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (tab === 'admin' && !(user?.isAdmin || user?.role === 'admin')) {
      setCurrentTab('home');
      window.location.hash = '';
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setCurrentTab(tab);
    window.location.hash = tab === 'home' ? '' : tab;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const renderContent = () => {
    switch (currentTab) {
      case 'home':
        return (
          <LandingView
            sports={sports}
            trendingVenues={venues}
            onSelectSport={handleSelectSport}
            onSelectVenue={setSelectedVenue}
            onExploreAll={() => handleTabNavigate('venues')}
            onOpenOwner={() => handleTabNavigate('owner')}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onExecuteSearch={handleSearchExecute}
            isOwner={isOwner}
          />
        );

      case 'venues':
        return (
          <VenuesCatalogView
            venues={venues}
            sports={sports}
            areas={areas}
            selectedSport={selectedSport}
            onSelectSport={(sp) => {
              setSelectedSport(sp);
              fetchVenues(sp, selectedArea, sortBy, searchQuery);
            }}
            selectedArea={selectedArea}
            onSelectArea={handleSelectArea}
            sortBy={sortBy}
            onSelectSort={handleSelectSort}
            searchQuery={searchQuery}
            onSearchChange={(q) => {
              setSearchQuery(q);
              fetchVenues(selectedSport, selectedArea, sortBy, q);
            }}
            onSelectVenue={setSelectedVenue}
            loading={loadingVenues}
            onResetFilters={handleResetFilters}
            isOwner={isOwner}
          />
        );

      case 'bookings':
        return (
          <MyBookingsView
            bookings={myBookings}
            onCancelBooking={handleCancelBooking}
            onExploreVenues={() => handleTabNavigate('venues')}
            newBookingId={newBookingId}
          />
        );

      case 'owner':
        if (!isOwner) {
          return (
            <LandingView
              sports={sports}
              trendingVenues={venues}
              onSelectSport={handleSelectSport}
              onSelectVenue={setSelectedVenue}
              onExploreAll={() => handleTabNavigate('venues')}
              onOpenOwner={() => handleTabNavigate('owner')}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              onExecuteSearch={handleSearchExecute}
              isOwner={false}
            />
          );
        }
        return (
          <OwnerPortal
            user={user}
            venues={ownerVenues}
            bookings={ownerBookings}
            onRefreshData={fetchOwnerData}
            onOpenAuth={() => setIsAuthOpen(true)}
            onUserUpdate={(updatedUser) => setUser(updatedUser)}
          />
        );

      case 'admin':
        if (!isAdmin) {
          return (
            <LandingView
              sports={sports}
              trendingVenues={venues}
              onSelectSport={handleSelectSport}
              onSelectVenue={setSelectedVenue}
              onExploreAll={() => handleTabNavigate('venues')}
              onOpenOwner={() => handleTabNavigate('owner')}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              onExecuteSearch={handleSearchExecute}
              isOwner={isOwner}
            />
          );
        }
        return (
          <AdminPanel
            user={user}
            onRefreshPublicData={() => {
              fetchSportsAndAreas();
              fetchVenues();
              fetchOwnerData();
            }}
            onNotify={addToast}
          />
        );

      case 'profile':
        return (
          <ProfileView
            user={user}
            onOpenAuth={() => setIsAuthOpen(true)}
            onLogout={handleLogout}
            onOpenAdmin={() => handleTabNavigate('admin')}
          />
        );

      case 'notfound':
      default:
        return (
          <NotFoundView
            onGoHome={() => handleTabNavigate('home')}
            onExploreVenues={() => handleTabNavigate('venues')}
          />
        );
    }
  };

  return (
    <div className="min-h-screen bg-background text-slate-100 flex flex-col font-sans pb-24 md:pb-8">

      {/* Floating Action Feedback Toasts */}
      <ToastNotification toasts={toasts} onDismiss={removeToast} />

      {/* Progressive Web App Install Banner */}
      <PwaInstallBanner />

      {/* Legal & Policy Modals */}
      <PolicyModal policy={activePolicy} onClose={() => setActivePolicy(null)} />

      <Navbar
        user={user}
        onOpenAuth={() => setIsAuthOpen(true)}
        onLogout={handleLogout}
        onOpenOwner={() => handleTabNavigate('owner')}
        onOpenAdmin={() => handleTabNavigate('admin')}
        onOpenProfile={() => handleTabNavigate('profile')}
        onNavigateHome={() => handleTabNavigate('home')}
      />

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 py-5">
        {currentTab !== 'home' && (
          <Breadcrumbs items={getBreadcrumbs()} onNavigate={handleTabNavigate} />
        )}
        {renderContent()}
      </main>

      <Footer onNavigate={handleTabNavigate} onOpenPolicy={setActivePolicy} onSelectSport={handleSelectSport} isOwner={isOwner} />

      <BottomNav
        currentTab={currentTab}
        onTabChange={handleTabNavigate}
        bookingsCount={myBookings.filter(b => b.status === 'confirmed').length}
        isOwner={isOwner}
        isAdmin={isAdmin}
      />

      {/* Modals */}
      <SlotBookingModal
        venue={selectedVenue}
        onClose={() => setSelectedVenue(null)}
        onBookingSuccess={handleBookingSuccess}
      />

      <AuthModal
        isOpen={isAuthOpen}
        onClose={() => setIsAuthOpen(false)}
        onSuccess={(loggedUser) => {
          setUser(loggedUser);
          fetchMyBookings();
          fetchOwnerData(loggedUser);
          if (loggedUser.role !== 'owner' && currentTab === 'owner') {
            handleTabNavigate('home');
          }
          addToast(
            'success',
            'Signed In Successfully',
            `Welcome, ${loggedUser.name}! (${loggedUser.role === 'owner' ? 'Turf Owner' : 'Player'})`
          );
        }}
      />

      {/* App Launch Logo Reveal Splash Screen */}
      {showSplash && (
        <SplashScreen onFinish={() => setShowSplash(false)} />
      )}
    </div>
  );
};
