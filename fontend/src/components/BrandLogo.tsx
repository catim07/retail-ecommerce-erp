import React, { useState, useEffect } from 'react';
import { resolveImageUrl } from '../utils/imageUrl';

export interface BrandLogoProps {
  /** Optional custom uploaded logo URL from AdminSystemSettings */
  logoUrl?: string;
  /** Optional brand display name (default: LOTTE Mart) */
  brandName?: string;
  /** Optional subtitle text (e.g. "Việt Nam" or "Admin Portal") */
  subtitle?: string;
  /** Visual variant for light or dark/red surfaces */
  variant?: 'onRed' | 'onLight' | 'onDark' | 'iconOnly';
  /** Sizing preset */
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_MAP = {
  sm: { icon: 'w-7 h-7', text: 'text-sm', pill: 'px-2 py-0.5 text-xs', sub: 'text-[10px]' },
  md: { icon: 'w-9 h-9', text: 'text-base', pill: 'px-2.5 py-1 text-sm', sub: 'text-xs' },
  lg: { icon: 'w-11 h-11', text: 'text-lg', pill: 'px-3 py-1.5 text-base', sub: 'text-xs' },
};

export const BrandLogo: React.FC<BrandLogoProps> = ({
  logoUrl,
  brandName = 'LOTTE Mart',
  subtitle,
  variant = 'onRed',
  size = 'md',
  className = '',
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [logoUrl]);

  const resolvedCustom = logoUrl && !imgFailed ? resolveImageUrl(logoUrl) : '';
  const iconSrc = resolvedCustom || '/logo-mark.png';
  const sz = SIZE_MAP[size];

  const handleImgError = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const target = e.currentTarget;
    if (resolvedCustom && target.src !== window.location.origin + '/logo-mark.png') {
      setImgFailed(true);
      target.src = '/logo-mark.png';
    } else if (!target.src.endsWith('/favicon.svg')) {
      target.src = '/favicon.svg';
    }
  };

  if (variant === 'iconOnly') {
    return (
      <img
        src={iconSrc}
        alt={brandName}
        onError={handleImgError}
        className={`${sz.icon} rounded-xl object-cover shadow-sm shrink-0 ${className}`}
      />
    );
  }

  const isOnRed = variant === 'onRed';
  const isOnDark = variant === 'onDark';

  return (
    <div className={`inline-flex items-center gap-2.5 shrink-0 select-none ${className}`}>
      <div
        className={`${sz.icon} rounded-xl overflow-hidden shrink-0 shadow-sm flex items-center justify-center ${
          isOnRed ? 'bg-white/15 ring-1 ring-white/30' : 'bg-[#E60012]/5 ring-1 ring-[#E60012]/15'
        }`}
      >
        <img
          src={iconSrc}
          alt={brandName}
          onError={handleImgError}
          className="w-full h-full object-cover"
        />
      </div>

      <div className="flex items-center gap-2 leading-none">
        {isOnRed ? (
          <div className={`inline-flex items-center gap-1.5 bg-white rounded-lg shadow-xs ${sz.pill}`}>
            <span className="font-black tracking-tight text-[#E60012]">LOTTE</span>
            <span className="w-px h-3.5 bg-red-200" />
            <span className="font-extrabold text-slate-900">Mart</span>
          </div>
        ) : (
          <div className="flex flex-col">
            <div className={`inline-flex items-center gap-1 ${sz.text} leading-tight`}>
              <span className="font-black tracking-tight text-[#E60012]">LOTTE</span>
              <span className={`font-extrabold ${isOnDark ? 'text-white' : 'text-slate-900 dark:text-white'}`}>
                Mart
              </span>
            </div>
            {subtitle && (
              <span
                className={`${sz.sub} font-semibold tracking-wide ${
                  isOnDark ? 'text-slate-400' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {subtitle}
              </span>
            )}
          </div>
        )}
        {isOnRed && subtitle && (
          <span className={`hidden sm:inline font-semibold text-white/90 ${sz.sub}`}>
            {subtitle}
          </span>
        )}
      </div>
    </div>
  );
};

export default BrandLogo;

