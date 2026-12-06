import React from 'react';
import { MapPin, LogIn, User as UserIcon, LogOut, ShieldCheck, Crown } from 'lucide-react';
import { User } from '../types';
import { triggerHaptic } from '../utils/device';
import { BrandLogo } from './BrandLogo';

interface NavbarProps {
  user: User | null;
  onOpenAuth: () => void;
  onLogout: () => void;
  onOpenOwner: () => void;
  onOpenAdmin?: () => void;
  onOpenProfile?: () => void;
  onNavigateHome?: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  user,
  onOpenAuth,
  onLogout,
  onOpenOwner,
  onOpenAdmin,
  onOpenProfile,
  onNavigateHome,
}) => {
  const isAdmin = Boolean(user?.isAdmin || user?.role === 'admin');
  return (
    <header className="sticky top-0 z-40 bg-[#0a0f0d]/90 backdrop-blur-xl border-b border-[#1e2923] px-4 py-3 safe-padding-top transition-all shadow-md">
      <div className="max-w-6xl mx-auto flex items-center justify-between">
        
        {/* Clickable Brand & City Tag */}
        <button
          onClick={() => {
            triggerHaptic();
            if (onNavigateHome) onNavigateHome();
          }}
          className="flex items-center space-x-2 text-left group focus:outline-none cursor-pointer"
          title="Return to Home Pitch"
        >
          <BrandLogo size="md" showSubtitle={false} />
          <span className="hidden sm:inline-flex items-center space-x-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-sport-500/10 text-sport-400 border border-sport-500/20 ml-1">
            <MapPin className="w-3 h-3 text-sport-400" />
            <span>Kurnool</span>
          </span>
        </button>

        {/* User Profile / Auth */}
        <div className="flex items-center space-x-2 sm:space-x-4">
          {user ? (
            <div className="flex items-center space-x-2">
              {isAdmin && onOpenAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic();
                    onOpenAdmin();
                  }}
                  className="hidden sm:inline-flex items-center space-x-1.5 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 px-3 py-1.5 rounded-xl border border-amber-500/30 text-xs font-black transition active:scale-95"
                  title="Open Platform Admin Panel"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Admin Panel</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  triggerHaptic();
                  if (user.role === 'owner') {
                    onOpenOwner();
                  } else if (onOpenProfile) {
                    onOpenProfile();
                  } else {
                    window.location.hash = 'profile';
                  }
                }}
                className="flex items-center space-x-2 bg-[#16201b] hover:bg-[#1f2d26] px-3 py-1.5 rounded-xl border border-[#1e2923] transition active:scale-95 text-left"
                title={user.role === 'owner' ? 'Open Turf Owner Portal' : 'Open Player Profile'}
              >
                {user.avatarUrl ? (
                  <img src={user.avatarUrl} alt={user.name} className="w-6 h-6 rounded-full object-cover border border-sport-500/40" />
                ) : (
                  <div className="w-6 h-6 rounded-full bg-sport-500/10 flex items-center justify-center text-sport-400 border border-sport-500/30">
                    <UserIcon className="w-3.5 h-3.5" />
                  </div>
                )}
                <span className="text-xs font-bold text-slate-200 max-w-[90px] sm:max-w-[120px] truncate">
                  {user.name}
                </span>
                {user.emailVerified && (
                  <span title="Verified Account">
                    <ShieldCheck className="w-3.5 h-3.5 text-sport-400 flex-shrink-0" />
                  </span>
                )}
                {user.role === 'owner' && (
                  <span className="inline-flex items-center space-x-1 text-[9px] bg-amber-500/20 text-amber-300 border border-amber-500/30 px-1.5 py-0.5 rounded font-black uppercase">
                    <Crown className="w-2.5 h-2.5" />
                    <span>Owner</span>
                  </span>
                )}
              </button>
              <button
                onClick={() => {
                  triggerHaptic();
                  onLogout();
                }}
                className="p-2 rounded-xl bg-[#16201b] hover:bg-rose-950/60 hover:text-rose-400 text-slate-400 border border-[#1e2923] transition active:scale-95"
                title="Sign Out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <button
              onClick={() => {
                triggerHaptic();
                onOpenAuth();
              }}
              className="flex items-center space-x-1.5 bg-sport-500 hover:bg-sport-400 text-black font-black px-4 py-2 rounded-xl text-xs shadow-glow transition active:scale-95"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign In</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
