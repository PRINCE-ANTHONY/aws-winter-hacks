import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Icon } from './icons';

export type ThemeMode = 'dark' | 'auto' | 'light';

const THEME_KEY = 'winterwise-theme';

function readStoredMode(): ThemeMode {
  try {
    const val = window.localStorage.getItem(THEME_KEY);
    if (val === 'dark' || val === 'light' || val === 'auto') return val;
  } catch {
    // Ignore restricted storage.
  }
  return 'dark';
}

function getSystemDay(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: light)').matches
  );
}

function getReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export interface ThemeContextValue {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  isDay: boolean;
  paused: boolean;
  setPaused: (paused: boolean) => void;
  reducedMotion: boolean;
}

const ThemeContext = createContext<ThemeContextValue>({
  mode: 'dark',
  setMode: () => {},
  isDay: false,
  paused: false,
  setPaused: () => {},
  reducedMotion: false,
});

export function useTheme() {
  return useContext(ThemeContext);
}

function applyRootTheme(mode: ThemeMode) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (mode === 'auto') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', mode);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(() => readStoredMode());
  const [systemDay, setSystemDay] = useState<boolean>(() => getSystemDay());
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => getReducedMotion());
  const [paused, setPausedState] = useState<boolean>(() => getReducedMotion());

  const isDay = mode === 'auto' ? systemDay : mode === 'light';

  useEffect(() => {
    applyRootTheme(mode);
  }, [mode]);

  useEffect(() => {
    document.body.classList.toggle('still', paused);
    return () => {
      document.body.classList.remove('still');
    };
  }, [paused]);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const scheme = window.matchMedia('(prefers-color-scheme: light)');
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onScheme = () => setSystemDay(scheme.matches);
    const onMotion = () => {
      setReducedMotion(motion.matches);
      if (motion.matches) setPausedState(true);
    };
    scheme.addEventListener?.('change', onScheme);
    motion.addEventListener?.('change', onMotion);
    return () => {
      scheme.removeEventListener?.('change', onScheme);
      motion.removeEventListener?.('change', onMotion);
    };
  }, []);

  const setMode = (next: ThemeMode) => {
    setModeState(next);
    applyRootTheme(next);
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      // Ignore restricted storage.
    }
  };

  return (
    <ThemeContext.Provider
      value={{ mode, setMode, isDay, paused, setPaused: setPausedState, reducedMotion }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function ThemeControls() {
  const { mode, setMode, paused, setPaused } = useTheme();
  return (
    <div className="header-actions">
      <button
        type="button"
        className="icon-btn"
        aria-label={paused ? 'Play animation' : 'Pause animation'}
        title={paused ? 'Play animation' : 'Pause animation'}
        aria-pressed={paused}
        onClick={() => setPaused(!paused)}
      >
        <Icon name={paused ? 'play' : 'pause'} />
      </button>
      <div className="theme-switch" role="group" aria-label="Sky theme">
        <button
          type="button"
          aria-label="Night mode"
          title="Night mode"
          aria-pressed={mode === 'dark'}
          onClick={() => setMode('dark')}
        >
          <Icon name="moon" />
        </button>
        <button
          type="button"
          aria-label="Auto theme"
          title="Auto theme"
          aria-pressed={mode === 'auto'}
          onClick={() => setMode('auto')}
        >
          Auto
        </button>
        <button
          type="button"
          aria-label="Day mode"
          title="Day mode"
          aria-pressed={mode === 'light'}
          onClick={() => setMode('light')}
        >
          <Icon name="sun" />
        </button>
      </div>
    </div>
  );
}
