import React from 'react';
import { User } from '../types';
import { triggerHaptic } from '../utils/device';
import { ShieldCheck, Users, Phone, Mail, MapPin } from 'lucide-react';

interface ProfileViewProps {
  user: User | null;
  onOpenAuth: () => void;
  onLogout: () => void;
}

export const ProfileView: React.FC<ProfileViewProps> = ({
  user,
  onOpenAuth,
  onLogout,
}) => {
  return (
    <div className="space-y-5 pb-20">
      
      {/* Page Header */}
      <div>
        <h1 className="text-xl sm:text-2xl font-black text-white uppercase tracking-tight">
          Account &amp; Player Settings
        </h1>
        <p className="text-xs text-slate-400">Manage your verified profile and Kurnool support details</p>
      </div>

      {/* Account Card */}
      <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-5">
        <h3 className="text-sm font-black text-white uppercase tracking-tight mb-3">Player Account</h3>
        {user ? (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center space-x-3">
              {user.avatarUrl ? (
                <img src={user.avatarUrl} alt={user.name} className="w-12 h-12 rounded-full border border-sport-500/40" />
              ) : (
                <div className="w-12 h-12 rounded-full bg-sport-500/20 text-sport-400 flex items-center justify-center font-bold text-base">
                  {user.name.charAt(0)}
                </div>
              )}
              <div>
                <div className="flex items-center space-x-1.5 flex-wrap">
                  <h4 className="font-bold text-sm text-white">{user.name}</h4>
                  {user.emailVerified && (
                    <span className="flex items-center space-x-1 text-[9px] bg-sport-500/20 text-sport-400 border border-sport-500/30 px-1.5 py-0.5 rounded font-bold">
                      <ShieldCheck className="w-2.5 h-2.5" />
                      <span>Google Verified</span>
                    </span>
                  )}
                  {user.phoneVerified && (
                    <span className="flex items-center space-x-1 text-[9px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-1.5 py-0.5 rounded font-bold">
                      <Phone className="w-2.5 h-2.5" />
                      <span>OTP Verified</span>
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400">{user.email}</p>
                <div className="flex items-center space-x-1.5 mt-0.5">
                  <span className="text-[10px] text-sport-400 font-bold uppercase">Role: {user.role}</span>
                  {user.phone && <span className="text-[10px] text-slate-500">• {user.phone}</span>}
                </div>
              </div>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <button
                onClick={() => {
                  triggerHaptic();
                  onOpenAuth();
                }}
                className="px-3 py-1.5 rounded-xl bg-[#16201b] hover:bg-sport-950/60 hover:text-sport-400 text-xs font-bold text-slate-300 border border-[#1e2923] transition flex items-center space-x-1"
                title="Switch Account"
              >
                <Users className="w-3.5 h-3.5" />
                <span>Switch</span>
              </button>
              <button
                onClick={() => {
                  triggerHaptic();
                  onLogout();
                }}
                className="px-3 py-1.5 rounded-xl bg-[#16201b] hover:bg-rose-950/60 hover:text-rose-400 text-xs font-bold text-slate-300 border border-[#1e2923] transition"
              >
                Sign Out
              </button>
            </div>
          </div>
        ) : (
          <div className="text-center py-4">
            <p className="text-xs text-slate-400 mb-3">You are browsing as a guest.</p>
            <button
              onClick={() => {
                triggerHaptic();
                onOpenAuth();
              }}
              className="px-5 py-2.5 rounded-xl bg-sport-500 hover:bg-sport-400 text-black font-extrabold text-xs shadow-glow transition"
            >
              Sign In or Register
            </button>
          </div>
        )}
      </div>

      {/* Kurnool Player Helpdesk */}
      <div className="bg-[#111815] border border-[#1e2923] rounded-2xl p-5 space-y-3">
        <h3 className="text-sm font-black text-white uppercase tracking-tight">Kurnool Support &amp; Help</h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <a
            href="tel:+919876543210"
            onClick={() => triggerHaptic('light')}
            className="flex items-center space-x-2 p-3 rounded-xl bg-[#0a0f0d] border border-[#1e2923] hover:border-sport-500/40 text-slate-200 transition"
          >
            <Phone className="w-4 h-4 text-sport-400 flex-shrink-0" />
            <span>+91 98765 43210</span>
          </a>
          <a
            href="mailto:support@bookmygame.kurnool.dev"
            onClick={() => triggerHaptic('light')}
            className="flex items-center space-x-2 p-3 rounded-xl bg-[#0a0f0d] border border-[#1e2923] hover:border-sport-500/40 text-slate-200 transition truncate"
          >
            <Mail className="w-4 h-4 text-sport-400 flex-shrink-0" />
            <span className="truncate">support@bookmygame.kurnool.dev</span>
          </a>
          <div className="flex items-center space-x-2 p-3 rounded-xl bg-[#0a0f0d] border border-[#1e2923] text-slate-300">
            <MapPin className="w-4 h-4 text-sport-400 flex-shrink-0" />
            <span>Kurnool, AP 518001</span>
          </div>
        </div>
      </div>

    </div>
  );
};
