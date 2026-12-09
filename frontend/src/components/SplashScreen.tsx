import React, { useState, useEffect, useRef } from 'react';
import { ChevronRight } from 'lucide-react';

interface SplashScreenProps {
  onFinish: () => void;
}

export const SplashScreen: React.FC<SplashScreenProps> = ({ onFinish }) => {
  const [isLoaded, setIsLoaded] = useState<boolean>(false);
  const [isExiting, setIsExiting] = useState<boolean>(false);
  const [playNonce] = useState<number>(() => Date.now());
  const loadedRef = useRef<boolean>(false);
  const exitingRef = useRef<boolean>(false);
  const timersRef = useRef<number[]>([]);

  const triggerExit = () => {
    if (exitingRef.current) return;
    exitingRef.current = true;
    setIsExiting(true);
    const doneTimer = window.setTimeout(() => {
      onFinish();
    }, 500);
    timersRef.current.push(doneTimer);
  };

  useEffect(() => {
    // Safety fallback so slow/offline environments never block entry into the app
    const fallbackTimer = window.setTimeout(() => {
      if (!loadedRef.current) {
        triggerExit();
      }
    }, 5500);
    timersRef.current.push(fallbackTimer);

    return () => {
      timersRef.current.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  const handleAnimationLoaded = () => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    setIsLoaded(true);

    // Full-screen intro reveal runs for 4.2s, then fades cleanly into the venue pitch
    const exitTimer = window.setTimeout(() => {
      triggerExit();
    }, 4200);
    timersRef.current.push(exitTimer);
  };

  return (
    <div
      className={`fixed inset-0 w-screen h-[100dvh] z-[9999] bg-[#020503] flex flex-col items-center justify-center overflow-hidden select-none transition-all duration-500 ${
        isExiting ? 'opacity-0 scale-105 pointer-events-none' : 'opacity-100 scale-100'
      }`}
    >
      {/* Full-Screen Edge-to-Edge Stadium & Neon Slash Backdrop */}
      <img
        src={`/splash-bg.jpg?v=${playNonce}`}
        alt=""
        aria-hidden="true"
        onLoad={handleAnimationLoaded}
        onError={() => triggerExit()}
        className={`absolute inset-0 w-full h-full object-cover pointer-events-none ${
          isLoaded ? 'animate-splash-bg' : 'opacity-0'
        }`}
      />

      {/* Full-Screen Radial Spotlight Blending Backdrop cleanly on Any Aspect Ratio */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            'radial-gradient(circle at 50% 48%, rgba(4, 16, 8, 0.15) 0%, rgba(2, 6, 3, 0.45) 60%, rgba(1, 3, 2, 0.85) 100%)',
        }}
      />

      {/* Full-Screen Sweeping Stadium Emerald Light Streak */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        <div
          className={`w-[55vw] h-[160vh] -top-[30vh] absolute bg-gradient-to-r from-transparent via-emerald-400/20 to-transparent blur-xl ${
            isLoaded ? 'animate-splash-streak' : 'opacity-0'
          }`}
        />
      </div>

      {/* Expanding Emerald Energy Shockwaves */}
      {isLoaded && (
        <>
          <div className="absolute top-1/2 left-1/2 w-[52vmin] h-[52vmin] rounded-full border-2 border-emerald-400/50 blur-[1px] pointer-events-none animate-splash-shockwave" />
          <div className="absolute top-1/2 left-1/2 w-[52vmin] h-[52vmin] rounded-full border border-sport-400/35 pointer-events-none animate-splash-shockwave-delayed" />
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[78vmin] h-[78vmin] rounded-full bg-emerald-500/15 blur-[95px] pointer-events-none" />
        </>
      )}

      {/* Center Hero Logo Lockup with Metallic Sheen Sweep */}
      <div
        className={`relative z-10 flex flex-col items-center justify-center px-6 ${
          isLoaded ? 'animate-splash-emblem' : 'opacity-0'
        }`}
      >
        <div
          className="relative w-[78vmin] h-[78vmin] max-w-[520px] max-h-[520px] min-w-[250px] min-h-[250px] flex items-center justify-center overflow-hidden"
          style={{
            WebkitMaskImage: 'radial-gradient(closest-side, rgba(0,0,0,1) 64%, rgba(0,0,0,0.45) 84%, rgba(0,0,0,0) 99%)',
            maskImage: 'radial-gradient(closest-side, rgba(0,0,0,1) 64%, rgba(0,0,0,0.45) 84%, rgba(0,0,0,0) 99%)',
          }}
        >
          <img
            src={`/logo-mark.png?v=${playNonce}`}
            alt="Book My Game — Book Play Enjoy"
            className="w-full h-full object-contain drop-shadow-[0_0_28px_rgba(34,197,94,0.45)]"
          />

          {/* Metallic Light Glare Sweeping Across the Shield */}
          <div
            className={`absolute -inset-y-12 w-24 bg-gradient-to-r from-transparent via-white/30 to-transparent blur-md pointer-events-none ${
              isLoaded ? 'animate-splash-sheen' : 'opacity-0'
            }`}
          />
        </div>

        {/* Bottom Progress Horizon Bar */}
        <div className="mt-4 w-48 sm:w-64 h-1 rounded-full bg-white/10 overflow-hidden backdrop-blur-sm">
          {isLoaded && (
            <div className="h-full w-full rounded-full bg-gradient-to-r from-emerald-500 via-green-400 to-emerald-300 shadow-[0_0_12px_rgba(34,197,94,0.9)] animate-splash-bar" />
          )}
        </div>
      </div>

      {/* Top Right Skip Button */}
      <button
        type="button"
        onClick={triggerExit}
        className="absolute top-[max(1.25rem,env(safe-area-inset-top))] right-[max(1.25rem,env(safe-area-inset-right))] z-30 flex items-center gap-1 px-4 py-2 rounded-full bg-black/45 hover:bg-emerald-500/20 text-slate-200 hover:text-white text-xs font-bold transition backdrop-blur-md border border-emerald-500/30 cursor-pointer shadow-lg"
      >
        <span>Skip</span>
        <ChevronRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
