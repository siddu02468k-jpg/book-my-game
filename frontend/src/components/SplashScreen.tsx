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
    }, 450);
    timersRef.current.push(doneTimer);
  };

  useEffect(() => {
    // Safety cap: if animation takes too long or fails offline, never block the app
    const fallbackTimer = window.setTimeout(() => {
      if (!loadedRef.current) {
        triggerExit();
      }
    }, 9000);
    timersRef.current.push(fallbackTimer);

    return () => {
      timersRef.current.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  const handleAnimationLoaded = () => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    setIsLoaded(true);

    // Total reveal duration is 5.8s (145 frames @ 25fps); fade out smoothly at final lockup
    const exitTimer = window.setTimeout(() => {
      triggerExit();
    }, 5800);
    timersRef.current.push(exitTimer);
  };

  return (
    <div
      className={`fixed inset-0 z-[9999] bg-[#050a07] flex flex-col items-center justify-center overflow-hidden select-none transition-all duration-500 ${
        isExiting ? 'opacity-0 scale-105 pointer-events-none' : 'opacity-100 scale-100'
      }`}
    >
      {/* Subtle ambient stadium glow so ultrawide cinema frame blends seamlessly */}
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[90vw] max-w-4xl h-64 bg-sport-500/10 rounded-full blur-[120px] pointer-events-none" />

      {/* Ground-to-Logo Stadium Reveal Animation */}
      <div className="relative z-10 w-full max-w-5xl px-0 sm:px-6 flex items-center justify-center">
        <img
          src={`/book-my-game-reveal.webp?v=${playNonce}`}
          alt="Book My Game Stadium Logo Reveal"
          onLoad={handleAnimationLoaded}
          onError={() => triggerExit()}
          className={`w-full max-h-[82vh] object-contain transition-opacity duration-300 ${
            isLoaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      </div>

      {/* Top Right Skip Button */}
      <button
        type="button"
        onClick={triggerExit}
        className="absolute top-5 right-5 z-30 flex items-center gap-1 px-3.5 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-slate-300 hover:text-white text-xs font-bold transition backdrop-blur-md border border-white/10 cursor-pointer"
      >
        <span>Skip</span>
        <ChevronRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
