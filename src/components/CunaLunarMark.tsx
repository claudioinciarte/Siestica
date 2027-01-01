'use client';

interface CunaLunarMarkProps {
  variant?: 'symbol' | 'lockup' | 'mono';
  size?: number;
  className?: string;
  decorative?: boolean;
}

function SymbolPaths({ simplified, mono }: { simplified: boolean; mono: boolean }) {
  const moonFill = mono ? 'currentColor' : 'var(--marca-luna, #FFC653)';
  const cribFill = mono ? 'currentColor' : 'var(--marca-cuna, #8D70CE)';

  if (simplified) {
    return (
      <>
        <path
          d="M9.5 32.8C12.9 38.6 18.8 42.2 25.6 42.2C32.6 42.2 38.6 38.2 41.4 32.2C38 34.8 33.4 36.2 28.4 36.2C20.9 36.2 14 34.9 9.5 32.8Z"
          fill={moonFill}
        />
        <path
          fill={cribFill}
          fillRule="evenodd"
          d="M9.5 13.5C9.5 10.5 12 8 15 8H17.5C21.5 8 24.4 11 24.4 15V16.6H37.4C39 16.6 40.1 18 39.8 19.6L38.2 27.6C37.7 30 35.6 31.8 33.1 31.8H16C13.2 31.8 10.9 29.7 10.6 26.9L9.5 13.5ZM19.2 20.6C19.2 19.5 20.1 18.6 21.2 18.6C22.3 18.6 23.2 19.5 23.2 20.6V26.2C23.2 27.3 22.3 28.2 21.2 28.2C20.1 28.2 19.2 27.3 19.2 26.2V20.6ZM27.6 20.6C27.6 19.5 28.5 18.6 29.6 18.6C30.7 18.6 31.6 19.5 31.6 20.6V26.2C31.6 27.3 30.7 28.2 29.6 28.2C28.5 28.2 27.6 27.3 27.6 26.2V20.6Z"
        />
        <rect x="16" y="31.4" width="3.2" height="3.2" rx="1.6" fill={cribFill} />
        <rect x="30" y="31.4" width="3.2" height="3.2" rx="1.6" fill={cribFill} />
      </>
    );
  }

  return (
    <>
      <path
        d="M11 33.2C14.2 38.4 19.6 41.8 25.8 41.8C32.2 41.8 37.8 38.1 40.6 32.6C37.4 35.1 33.2 36.6 28.6 36.6C21.5 36.6 15.1 35.2 11 33.2Z"
        fill={moonFill}
        stroke={mono ? 'none' : 'var(--marca-luna-borde, rgba(32, 19, 63, 0.25))'}
        strokeWidth={mono ? 0 : 0.7}
      />
      <path
        fill={cribFill}
        fillRule="evenodd"
        d="M10.5 14C10.5 11.2 12.8 9 15.6 9H17.5C21.1 9 23.8 11.8 23.8 15.4V17H36.6C38 17 39 18.1 38.8 19.5L37.4 27.6C37 29.8 35.1 31.4 32.9 31.4H16.4C13.9 31.4 11.8 29.5 11.5 27L10.5 14ZM18.4 20.6C18.4 19.8 19 19.2 19.8 19.2C20.6 19.2 21.2 19.8 21.2 20.6V26.4C21.2 27.2 20.6 27.8 19.8 27.8C19 27.8 18.4 27.2 18.4 26.4V20.6ZM24.2 20.6C24.2 19.8 24.8 19.2 25.6 19.2C26.4 19.2 27 19.8 27 20.6V26.4C27 27.2 26.4 27.8 25.6 27.8C24.8 27.8 24.2 27.2 24.2 26.4V20.6ZM30 20.6C30 19.8 30.6 19.2 31.4 19.2C32.2 19.2 32.8 19.8 32.8 20.6V26.4C32.8 27.2 32.2 27.8 31.4 27.8C30.6 27.8 30 27.2 30 26.4V20.6Z"
      />
      <rect x="16.5" y="31.2" width="2.8" height="3.2" rx="1.4" fill={cribFill} />
      <rect x="30.2" y="31.2" width="2.8" height="3.2" rx="1.4" fill={cribFill} />
      <path
        d="M36.5 6.8L37.6 10L40.8 11.1L37.6 12.2L36.5 15.4L35.4 12.2L32.2 11.1L35.4 10L36.5 6.8Z"
        fill={moonFill}
        stroke={mono ? 'none' : 'var(--marca-luna-borde, rgba(32, 19, 63, 0.25))'}
        strokeWidth={mono ? 0 : 0.6}
      />
    </>
  );
}

export function CunaLunarMark({
  variant = 'symbol',
  size = 32,
  className,
  decorative = false,
}: CunaLunarMarkProps) {
  const simplified = size <= 24;
  const mono = variant === 'mono';

  if (variant === 'lockup') {
    const iconSize = size;
    const gap = Math.max(6, Math.round((iconSize * 6) / 48));
    return (
      <span
        className={className}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: `${gap}px`,
          lineHeight: 1,
        }}
      >
        <svg
          width={iconSize}
          height={iconSize}
          viewBox="0 0 48 48"
          aria-hidden="true"
          style={{ flexShrink: 0 }}
        >
          <SymbolPaths simplified={simplified} mono={false} />
        </svg>
        <span
          style={{
            fontSize: `${Math.round(iconSize * 0.62)}px`,
            fontWeight: 900,
            letterSpacing: '-0.025em',
            color: 'var(--tinta)',
          }}
        >
          Siestica
        </span>
      </span>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      className={className}
      style={{ flexShrink: 0, display: 'block' }}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : 'Siestica'}
      aria-hidden={decorative ? true : undefined}
    >
      <SymbolPaths simplified={simplified} mono={mono} />
    </svg>
  );
}
