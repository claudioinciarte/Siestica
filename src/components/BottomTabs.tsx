'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useSiestica } from '@/data/SiesticaContext';

interface BottomTabsProps {
  onOpenPlus: () => void;
}

export function BottomTabs({ onOpenPlus }: BottomTabsProps) {
  const pathname = usePathname();
  const { state, setTheme } = useSiestica();

  const toggleTheme = () => {
    const systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const currentRendered =
      state.theme === 'system' ? (systemDark ? 'dark' : 'light') : state.theme;
    const target = currentRendered === 'dark' ? 'light' : 'dark';
    const matchesSystem = (target === 'dark') === systemDark;
    setTheme(matchesSystem ? 'system' : target);
  };

  const isHoy = pathname === '/hoy' || pathname === '/';
  const isHistorial = pathname === '/historial';
  const isPerfil = pathname === '/perfil';

  return (
    <nav className="floating-dock" aria-label="Principal">
      <div className="floating-dock-pill">
        <Link
          href="/hoy"
          className="dock-link"
          aria-current={isHoy ? 'page' : undefined}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="8" />
            <path d="M12 8v4l3 2" />
          </svg>
          <span>Hoy</span>
        </Link>

        <Link
          href="/historial"
          className="dock-link"
          aria-current={isHistorial ? 'page' : undefined}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 6h13M8 12h13M8 18h13" />
            <circle cx="4" cy="6" r="1" fill="currentColor" />
            <circle cx="4" cy="12" r="1" fill="currentColor" />
            <circle cx="4" cy="18" r="1" fill="currentColor" />
          </svg>
          <span>Historial</span>
        </Link>

        <button
          type="button"
          className="fab-plus"
          aria-label="Registrar evento de sueño"
          onClick={onOpenPlus}
        >
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>

        <Link
          href="/perfil"
          className="dock-link"
          aria-current={isPerfil ? 'page' : undefined}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="8" r="4" />
            <path d="M4 20c1.8-3.6 5-5.5 8-5.5s6.2 1.9 8 5.5" />
          </svg>
          <span>Perfil</span>
        </Link>

        <button
          type="button"
          className="dock-link dock-theme-btn"
          aria-label="Cambiar tema claro u oscuro"
          onClick={toggleTheme}
        >
          <svg className="theme-icon-sun" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 3v2M12 19v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M3 12h2M19 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
          </svg>
          <svg className="theme-icon-moon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 14.5A8 8 0 0 1 9.5 4a8.2 8.2 0 1 0 10.5 10.5Z" />
          </svg>
          <span>Tema</span>
        </button>
      </div>
    </nav>
  );
}
