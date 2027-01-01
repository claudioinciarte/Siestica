'use client';

import { SleepEventKind } from '@/domain/types';

export function EventGlyph({
  kind,
  size = 32,
}: {
  kind: SleepEventKind;
  size?: number;
}) {
  if (kind === 'WOKE_UP') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 36 36"
        aria-hidden="true"
        style={{ flexShrink: 0, display: 'block' }}
      >
        <circle cx="18" cy="18" r="16" fill="var(--glyph-wake-bg)" />
        <path
          d="M11 22h14M13.5 25.5h9"
          stroke="var(--glyph-wake-fg)"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
        <path
          d="M11.5 21a6.5 6.5 0 0 1 13 0"
          fill="var(--accion)"
          stroke="var(--glyph-wake-fg)"
          strokeWidth="1.6"
        />
        <path
          d="M18 9.2v2.4M10.8 12.6l1.7 1.7M25.2 12.6l-1.7 1.7"
          stroke="var(--glyph-wake-fg)"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (kind === 'NAP') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 36 36"
        aria-hidden="true"
        style={{ flexShrink: 0, display: 'block' }}
      >
        <circle cx="18" cy="18" r="16" fill="var(--glyph-nap-bg)" />
        <path
          d="M11.5 20.5a6.5 6.5 0 0 1 13 0"
          fill="var(--acento)"
          opacity="0.9"
        />
        <path
          d="M10.5 23.5a3.6 3.6 0 0 1 3.4-3.6 4.4 4.4 0 0 1 8.3-.7 3.2 3.2 0 0 1 3.3 3.2c0 1.4-1.1 2.6-2.5 2.6H12.9a2.4 2.4 0 0 1-2.4-1.5Z"
          fill="var(--tinta)"
          opacity="0.9"
        />
        <path
          d="M18 8.8v2M11.8 11.4l1.4 1.4M24.2 11.4l-1.4 1.4"
          stroke="var(--acento)"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (kind === 'BED_TIME') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 36 36"
        aria-hidden="true"
        style={{ flexShrink: 0, display: 'block' }}
      >
        <circle cx="18" cy="18" r="16" fill="var(--glyph-bed-bg)" />
        <path
          d="M21.4 10.6a7.8 7.8 0 1 0 4.8 13.9A6.4 6.4 0 0 1 21.4 10.6Z"
          fill="var(--accion)"
          stroke="var(--glyph-bed-fg)"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <path
          d="M11 25.5h14"
          stroke="var(--glyph-bed-fg)"
          strokeWidth="2"
          strokeLinecap="round"
          opacity="0.8"
        />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      aria-hidden="true"
      style={{ flexShrink: 0, display: 'block' }}
    >
      <circle cx="18" cy="18" r="16" fill="var(--glyph-nwake-bg)" />
      <path
        d="M18 9.2l2.1 5.4 5.7 2.1-5.7 2.1L18 24.2l-2.1-5.4-5.7-2.1 5.7-2.1L18 9.2Z"
        fill="var(--glyph-nwake-fg)"
      />
      <circle cx="25.5" cy="11.2" r="1.4" fill="var(--accion)" />
      <circle cx="11.2" cy="24" r="1.2" fill="var(--glyph-nwake-fg)" opacity="0.7" />
    </svg>
  );
}
