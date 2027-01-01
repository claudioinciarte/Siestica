import { AppState, ThemePreference } from '@/domain/types';
import { createInitialAppState } from '@/domain/fixtures';

export const STORAGE_KEY = 'siestica:h015:state:v1';
export const COLOR_SCHEME_KEY = 'color-scheme';

export function loadAppState(): AppState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AppState>;
    if (!parsed || !Array.isArray(parsed.children) || parsed.children.length === 0) {
      return null;
    }
    const base = createInitialAppState();
    return {
      ...base,
      ...parsed,
      children: parsed.children,
      eventsByChild: parsed.eventsByChild ?? base.eventsByChild,
      forecastsByChild: parsed.forecastsByChild ?? base.forecastsByChild,
      conflictByChild: parsed.conflictByChild ?? base.conflictByChild,
    };
  } catch {
    return null;
  }
}

export function saveAppState(state: AppState): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function applyThemePreference(theme: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const meta = document.querySelector('meta[name="color-scheme"]');
  const content = theme === 'system' ? 'light dark' : theme;
  if (meta) {
    meta.setAttribute('content', content);
  }
  try {
    if (theme === 'system') {
      window.localStorage.removeItem(COLOR_SCHEME_KEY);
    } else {
      window.localStorage.setItem(COLOR_SCHEME_KEY, theme);
    }
  } catch {
    // Ignore storage errors while still applying theme in memory
  }
}

export function readStoredThemePreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const stored = window.localStorage.getItem(COLOR_SCHEME_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
    return 'system';
  } catch {
    return 'system';
  }
}
