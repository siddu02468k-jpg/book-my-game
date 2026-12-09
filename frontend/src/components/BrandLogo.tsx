import React from 'react';

interface BrandLogoProps {
  variant?: 'full' | 'badge' | 'icon';
  size?: 'sm' | 'md' | 'lg';
  showSubtitle?: boolean;
  className?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  variant = 'full',
  size = 'md',
  showSubtitle = true,
  className = '',
}) => {
  const iconDimensions = {
    sm: 'w-8 h-8 rounded-lg',
    md: 'w-10 h-10 sm:w-11 sm:h-11 rounded-xl',
    lg: 'w-12 h-12 sm:w-14 sm:h-14 rounded-2xl',
  };

  const ShieldEmblem = ({ dimClass }: { dimClass: string }) => (
    <div
      className={`relative flex-shrink-0 overflow-hidden bg-[#030704] border border-emerald-500/35 shadow-[0_0_16px_rgba(34,197,94,0.3)] group-hover:border-emerald-400/70 group-hover:shadow-[0_0_22px_rgba(34,197,94,0.5)] transition-all duration-300 ${dimClass}`}
    >
      <img
        src="/logo-mark.png"
        alt="Book My Game Logo"
        className="w-full h-full object-contain p-0.5"
        loading="eager"
      />
    </div>
  );

  if (variant === 'icon') {
    return <ShieldEmblem dimClass={iconDimensions[size]} />;
  }

  const textSizes = {
    sm: 'text-sm sm:text-base',
    md: 'text-base sm:text-lg',
    lg: 'text-xl sm:text-2xl',
  };

  const badgeSizes = {
    sm: 'px-2 py-0.5 text-[10px] tracking-wider',
    md: 'px-2.5 py-0.5 text-xs tracking-wider',
    lg: 'px-3.5 py-1 text-sm tracking-widest',
  };

  return (
    <div className={`flex items-center space-x-2.5 select-none ${className}`}>
      <ShieldEmblem dimClass={iconDimensions[size]} />

      <div>
        <div className="flex items-center space-x-1.5">
          <span className={`font-black tracking-tight text-white uppercase ${textSizes[size]}`}>
            BOOK MY
          </span>

          <div
            className={`relative inline-flex items-center justify-center rounded-lg bg-gradient-to-r from-sport-500 to-sport-400 text-black font-black uppercase shadow-glow-sm ${badgeSizes[size]}`}
          >
            <span className="relative z-10 font-black">GAME</span>
          </div>
        </div>

        {showSubtitle && (
          <p className="text-[10px] font-bold text-emerald-400/80 tracking-[0.2em] uppercase hidden sm:block">
            BOOK • PLAY • ENJOY
          </p>
        )}
      </div>
    </div>
  );
};
