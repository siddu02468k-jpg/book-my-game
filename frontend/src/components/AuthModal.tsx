import React, { useState, useEffect, useRef } from 'react';
import { X, ShieldCheck, RefreshCw, AlertCircle, ExternalLink } from 'lucide-react';
import { api } from '../services/api';
import { User } from '../types';
import { triggerHaptic } from '../utils/device';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (user: User) => void;
}

declare global {
  interface Window {
    google?: any;
  }
}

export const AuthModal: React.FC<AuthModalProps> = ({ isOpen, onClose, onSuccess }) => {
  const [role, setRole] = useState<'player' | 'owner'>('player');
  const [googleClientId, setGoogleClientId] = useState<string>(
    () => (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim()
  );
  const [configLoading, setConfigLoading] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [showSetupHelp, setShowSetupHelp] = useState<boolean>(false);

  const googleBtnRef = useRef<HTMLDivElement>(null);
  const roleRef = useRef<'player' | 'owner'>(role);
  roleRef.current = role;

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setShowSetupHelp(false);

    const loadConfig = async () => {
      try {
        setConfigLoading(true);
        const cfg = await api.getAuthConfig();
        const resolvedClientId = cfg.googleClientId || (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();
        setGoogleClientId(resolvedClientId);
      } catch {
        // Keep build-time env if present
      } finally {
        setConfigLoading(false);
      }
    };

    loadConfig();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !googleClientId) return;

    let attempts = 0;
    const renderGoogleButton = () => {
      if (window.google?.accounts?.id && googleBtnRef.current) {
        try {
          window.google.accounts.id.initialize({
            client_id: googleClientId,
            callback: handleGoogleCredential,
            ux_mode: 'popup',
          });
          googleBtnRef.current.innerHTML = '';
          window.google.accounts.id.renderButton(googleBtnRef.current, {
            theme: 'outline',
            size: 'large',
            type: 'standard',
            shape: 'pill',
            text: 'continue_with',
            width: 340,
          });
          return true;
        } catch (err) {
          console.warn('Google Sign-In render error:', err);
        }
      }
      return false;
    };

    if (!renderGoogleButton()) {
      const poll = window.setInterval(() => {
        attempts += 1;
        if (renderGoogleButton() || attempts > 20) {
          window.clearInterval(poll);
        }
      }, 250);
      return () => window.clearInterval(poll);
    }
  }, [isOpen, googleClientId]);

  const handleGoogleCredential = async (response: { credential?: string }) => {
    if (!response?.credential) {
      setError('Google did not return a valid sign-in credential.');
      return;
    }

    try {
      setLoading(true);
      setError(null);
      const user = await api.googleSignIn(response.credential, roleRef.current);
      triggerHaptic('heavy');
      onSuccess(user);
      onClose();
    } catch (err: any) {
      setError(err.message || 'Google Sign-In failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleFallbackGoogleClick = () => {
    triggerHaptic();
    if (!googleClientId) {
      setShowSetupHelp(true);
      setError(
        'Google OAuth Client ID is not configured yet. Add your Google Cloud Web Client ID in backend/.env (GOOGLE_CLIENT_ID) to open accounts.google.com directly.'
      );
      return;
    }
    if (window.google?.accounts?.id) {
      window.google.accounts.id.prompt();
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-[#0f1512] border border-[#1e2923] w-full max-w-md rounded-3xl p-6 shadow-2xl relative flex flex-col">

        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-[#1e2923]">
          <div>
            <h3 className="text-base font-black text-white uppercase tracking-tight flex items-center space-x-2">
              <ShieldCheck className="w-4 h-4 text-sport-400" />
              <span>Sign In to Book My Game</span>
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Continue directly with your verified Google account.
            </p>
          </div>
          <button
            onClick={() => {
              triggerHaptic();
              onClose();
            }}
            className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-[#16201b] transition"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Error Alert */}
        {error && (
          <div className="mt-3 p-3 rounded-xl bg-rose-950/60 border border-rose-800 text-rose-300 text-xs flex items-start space-x-2">
            <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
            <span className="flex-1 leading-snug">{error}</span>
          </div>
        )}

        {/* Role Selector */}
        <div className="mt-4 p-3 rounded-2xl bg-[#16201b] border border-[#1e2923] space-y-2">
          <label className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">
            Continue as
          </label>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setRole('player')}
              className={`py-2 px-3 rounded-xl font-bold text-xs transition text-center ${
                role === 'player'
                  ? 'bg-sport-500 text-black'
                  : 'bg-[#0a0f0d] text-slate-400 hover:text-white border border-[#1e2923]'
              }`}
            >
              Player (Book Turfs)
            </button>
            <button
              type="button"
              onClick={() => setRole('owner')}
              className={`py-2 px-3 rounded-xl font-bold text-xs transition text-center ${
                role === 'owner'
                  ? 'bg-amber-400 text-black'
                  : 'bg-[#0a0f0d] text-slate-400 hover:text-white border border-[#1e2923]'
              }`}
            >
              Turf Owner (List Ground)
            </button>
          </div>
        </div>

        {/* Continue with Google Button */}
        <div className="mt-4">
          {configLoading ? (
            <div className="py-3 flex items-center justify-center space-x-2 text-xs text-slate-400 bg-[#16201b] rounded-full border border-[#1e2923]">
              <RefreshCw className="w-4 h-4 animate-spin text-sport-400" />
              <span>Connecting to Google...</span>
            </div>
          ) : googleClientId ? (
            <div className="flex flex-col items-center space-y-2">
              <div ref={googleBtnRef} className="min-h-[44px] flex items-center justify-center" />
              {loading && (
                <div className="flex items-center space-x-2 text-xs text-sport-400">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Signing you in with Google...</span>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={handleFallbackGoogleClick}
              className="w-full flex items-center justify-center space-x-3 py-3 px-4 rounded-full bg-white hover:bg-slate-100 text-slate-900 font-bold text-sm shadow-md transition active:scale-[0.98]"
            >
              <svg className="w-5 h-5 flex-shrink-0" viewBox="0 0 24 24">
                <path
                  fill="#4285F4"
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                />
                <path
                  fill="#34A853"
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                />
                <path
                  fill="#EA4335"
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                />
              </svg>
              <span>Continue with Google</span>
            </button>
          )}
        </div>

        {/* Setup Link (only shown if clicked before GOOGLE_CLIENT_ID is added) */}
        {showSetupHelp && !googleClientId && (
          <div className="mt-3 p-3 rounded-xl bg-[#16201b] border border-[#1e2923] text-[11px] text-slate-300 space-y-1.5">
            <p className="font-semibold text-white">One-time Google setup required for your app:</p>
            <p>
              Create a free Web OAuth Client ID in Google Cloud Console and add{' '}
              <code className="text-sport-400 font-mono">http://localhost:5000</code> and{' '}
              <code className="text-sport-400 font-mono">https://book-my-game.onrender.com</code> as Authorized JavaScript origins.
            </p>
            <a
              href="https://console.cloud.google.com/apis/credentials"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center space-x-1 text-sport-400 hover:underline font-bold"
            >
              <span>Open Google Cloud Console</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        )}

        <p className="mt-4 text-[11px] text-slate-500 text-center leading-relaxed">
          Your Google account is verified directly by Google and saved in the backend for bookings and match passes.
        </p>

      </div>
    </div>
  );
};
