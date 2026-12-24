import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { coachVoice, type NeuralVoiceId } from '../services/coachVoice';
import { notificationService } from '../services/notifications';
import { soundService, type SoundThemePreference } from '../services/sound';

export type ThemeMode = 'dark' | 'light';
export type BoardTheme = 'emerald' | 'slate' | 'brown' | 'custom';
export type PieceSet = 'neo' | 'cburnett' | 'merida' | 'alpha' | 'custom';

export interface CustomPieceStyle {
  hue: number;        // 0..360 deg
  saturation: number; // 50..200 %
  contrast: number;   // 80..150 %
}

export interface UserPreferences {
  theme: ThemeMode;
  boardTheme: BoardTheme;
  pieceSet: PieceSet;
  customBoardLight: string;
  customBoardDark: string;
  customPiece: CustomPieceStyle;
  soundEnabled: boolean;
  soundTheme: SoundThemePreference;
  soundVolume: number;
  premoveEnabled: boolean;
  notificationsEnabled: boolean;
  tutorVoiceEnabled: boolean;
  tutorVoiceRate: number;
  tutorVoiceId: NeuralVoiceId;
}

const STORAGE_KEY = 'cp_prefs';

const DEFAULT_PREFS: UserPreferences = {
  theme: 'dark',
  boardTheme: 'emerald',
  pieceSet: 'neo',
  customBoardLight: '#f0d9b5',
  customBoardDark: '#b58863',
  customPiece: {
    hue: 0,
    saturation: 100,
    contrast: 100,
  },
  soundEnabled: true,
  soundTheme: 'auto',
  soundVolume: 80,
  premoveEnabled: true,
  notificationsEnabled: true,
  tutorVoiceEnabled: false,
  tutorVoiceRate: 1.0,
  tutorVoiceId: 'en-US-AndrewNeural',
};

function isHexColor(val: unknown): val is string {
  return typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val);
}

function loadPreferences(): UserPreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<UserPreferences>;
    return {
      theme: parsed.theme === 'light' ? 'light' : 'dark',
      boardTheme:
        parsed.boardTheme === 'slate' ||
        parsed.boardTheme === 'brown' ||
        parsed.boardTheme === 'custom'
          ? parsed.boardTheme
          : 'emerald',
      pieceSet:
        parsed.pieceSet === 'cburnett' ||
        parsed.pieceSet === 'merida' ||
        parsed.pieceSet === 'alpha' ||
        parsed.pieceSet === 'custom'
          ? parsed.pieceSet
          : 'neo',
      customBoardLight: isHexColor(parsed.customBoardLight)
        ? parsed.customBoardLight
        : DEFAULT_PREFS.customBoardLight,
      customBoardDark: isHexColor(parsed.customBoardDark)
        ? parsed.customBoardDark
        : DEFAULT_PREFS.customBoardDark,
      customPiece: {
        hue:
          typeof parsed.customPiece?.hue === 'number'
            ? Math.max(0, Math.min(360, parsed.customPiece.hue))
            : 0,
        saturation:
          typeof parsed.customPiece?.saturation === 'number'
            ? Math.max(50, Math.min(200, parsed.customPiece.saturation))
            : 100,
        contrast:
          typeof parsed.customPiece?.contrast === 'number'
            ? Math.max(80, Math.min(150, parsed.customPiece.contrast))
            : 100,
      },
      soundEnabled:
        typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : true,
      soundTheme:
        parsed.soundTheme === 'wood' ||
        parsed.soundTheme === 'glass' ||
        parsed.soundTheme === 'tournament'
          ? parsed.soundTheme
          : 'auto',
      soundVolume:
        typeof parsed.soundVolume === 'number'
          ? Math.max(0, Math.min(100, parsed.soundVolume))
          : 80,
      premoveEnabled:
        typeof parsed.premoveEnabled === 'boolean'
          ? parsed.premoveEnabled
          : true,
      notificationsEnabled:
        typeof parsed.notificationsEnabled === 'boolean'
          ? parsed.notificationsEnabled
          : true,
      tutorVoiceEnabled:
        typeof parsed.tutorVoiceEnabled === 'boolean'
          ? parsed.tutorVoiceEnabled
          : false,
      tutorVoiceRate:
        typeof parsed.tutorVoiceRate === 'number'
          ? Math.max(0.75, Math.min(1.35, parsed.tutorVoiceRate))
          : 1.0,
      tutorVoiceId:
        parsed.tutorVoiceId === 'en-US-AriaNeural' ||
        parsed.tutorVoiceId === 'en-GB-RyanNeural' ||
        parsed.tutorVoiceId === 'en-GB-SoniaNeural'
          ? parsed.tutorVoiceId
          : 'en-US-AndrewNeural',
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

interface PreferencesContextValue {
  prefs: UserPreferences;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setBoardTheme: (boardTheme: BoardTheme) => void;
  setPieceSet: (pieceSet: PieceSet) => void;
  setCustomBoardColors: (light: string, dark: string) => void;
  setCustomPiece: (patch: Partial<CustomPieceStyle>) => void;
  setSoundEnabled: (enabled: boolean) => void;
  setSoundTheme: (soundTheme: SoundThemePreference) => void;
  setSoundVolume: (volume: number) => void;
  setPremoveEnabled: (enabled: boolean) => void;
  setNotificationsEnabled: (enabled: boolean) => void;
  setTutorVoiceEnabled: (enabled: boolean) => void;
  setTutorVoiceRate: (rate: number) => void;
  setTutorVoiceId: (voiceId: NeuralVoiceId) => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState<UserPreferences>(loadPreferences);

  useEffect(() => {
    const root = document.documentElement;
    if (prefs.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    root.style.setProperty('--cp-board-light', prefs.customBoardLight);
    root.style.setProperty('--cp-board-dark', prefs.customBoardDark);

    const pieceFilter =
      prefs.customPiece.hue !== 0
        ? `sepia(0.55) hue-rotate(${prefs.customPiece.hue}deg) saturate(${prefs.customPiece.saturation}%) contrast(${prefs.customPiece.contrast}%)`
        : `saturate(${prefs.customPiece.saturation}%) contrast(${prefs.customPiece.contrast}%)`;
    root.style.setProperty('--cp-piece-filter', pieceFilter);

    soundService.setEnabled(prefs.soundEnabled);
    soundService.setVolume(prefs.soundVolume);
    soundService.setSoundThemePreference(prefs.soundTheme, prefs.boardTheme);

    coachVoice.setEnabled(prefs.tutorVoiceEnabled);
    coachVoice.setRate(prefs.tutorVoiceRate);
    coachVoice.setVoiceId(prefs.tutorVoiceId);
    notificationService.setEnabled(prefs.notificationsEnabled);

    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota / private mode errors
    }
  }, [prefs]);

  const setTheme = useCallback((theme: ThemeMode) => {
    setPrefs((prev) => ({ ...prev, theme }));
  }, []);

  const toggleTheme = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      theme: prev.theme === 'dark' ? 'light' : 'dark',
    }));
  }, []);

  const setBoardTheme = useCallback((boardTheme: BoardTheme) => {
    setPrefs((prev) => ({ ...prev, boardTheme }));
  }, []);

  const setPieceSet = useCallback((pieceSet: PieceSet) => {
    setPrefs((prev) => ({ ...prev, pieceSet }));
  }, []);

  const setCustomBoardColors = useCallback((light: string, dark: string) => {
    setPrefs((prev) => ({
      ...prev,
      boardTheme: 'custom',
      customBoardLight: light,
      customBoardDark: dark,
    }));
  }, []);

  const setCustomPiece = useCallback((patch: Partial<CustomPieceStyle>) => {
    setPrefs((prev) => ({
      ...prev,
      pieceSet: 'custom',
      customPiece: { ...prev.customPiece, ...patch },
    }));
  }, []);

  const setSoundEnabled = useCallback((soundEnabled: boolean) => {
    setPrefs((prev) => ({ ...prev, soundEnabled }));
  }, []);

  const setSoundTheme = useCallback((soundTheme: SoundThemePreference) => {
    setPrefs((prev) => ({ ...prev, soundTheme }));
  }, []);

  const setSoundVolume = useCallback((soundVolume: number) => {
    setPrefs((prev) => ({
      ...prev,
      soundVolume: Math.max(0, Math.min(100, soundVolume)),
    }));
  }, []);

  const setPremoveEnabled = useCallback((premoveEnabled: boolean) => {
    setPrefs((prev) => ({ ...prev, premoveEnabled }));
  }, []);

  const setNotificationsEnabled = useCallback((notificationsEnabled: boolean) => {
    setPrefs((prev) => ({ ...prev, notificationsEnabled }));
  }, []);

  const setTutorVoiceEnabled = useCallback((tutorVoiceEnabled: boolean) => {
    setPrefs((prev) => ({ ...prev, tutorVoiceEnabled }));
  }, []);

  const setTutorVoiceRate = useCallback((tutorVoiceRate: number) => {
    setPrefs((prev) => ({
      ...prev,
      tutorVoiceRate: Math.max(0.75, Math.min(1.35, tutorVoiceRate)),
    }));
  }, []);

  const setTutorVoiceId = useCallback((tutorVoiceId: NeuralVoiceId) => {
    setPrefs((prev) => ({ ...prev, tutorVoiceId }));
  }, []);

  return (
    <PreferencesContext.Provider
      value={{
        prefs,
        setTheme,
        toggleTheme,
        setBoardTheme,
        setPieceSet,
        setCustomBoardColors,
        setCustomPiece,
        setSoundEnabled,
        setSoundTheme,
        setSoundVolume,
        setPremoveEnabled,
        setNotificationsEnabled,
        setTutorVoiceEnabled,
        setTutorVoiceRate,
        setTutorVoiceId,
      }}
    >
      {children}
    </PreferencesContext.Provider>
  );
}

export function usePreferences(): PreferencesContextValue {
  const ctx = useContext(PreferencesContext);
  if (!ctx) {
    throw new Error('usePreferences must be used within PreferencesProvider');
  }
  return ctx;
}
