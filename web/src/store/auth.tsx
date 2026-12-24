import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { api, ApiError } from '../services/api';
import type { ClaimRequest, LoginRequest, UserProfile } from '../types/contracts';

export type AuthModalTab = 'claim' | 'login';

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  error: string | null;
  authModalOpen: boolean;
  authModalTab: AuthModalTab;
  openAuthModal: (tab?: AuthModalTab) => void;
  closeAuthModal: () => void;
  refreshMe: () => Promise<void>;
  claimUsername: (payload: ClaimRequest) => Promise<UserProfile>;
  login: (payload: LoginRequest) => Promise<UserProfile>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState<boolean>(false);
  const [authModalTab, setAuthModalTab] = useState<AuthModalTab>('claim');

  const refreshMe = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const profile = await api.getMe();
      setUser(profile);
    } catch (err) {
      const message =
        err instanceof ApiError
          ? err.message
          : 'Unable to reach Chess Park server.';
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  const openAuthModal = useCallback((tab: AuthModalTab = 'claim') => {
    setAuthModalTab(tab);
    setAuthModalOpen(true);
  }, []);

  const closeAuthModal = useCallback(() => {
    setAuthModalOpen(false);
  }, []);

  const claimUsername = useCallback(async (payload: ClaimRequest) => {
    const profile = await api.claimUsername(payload);
    setUser(profile);
    setError(null);
    return profile;
  }, []);

  const login = useCallback(async (payload: LoginRequest) => {
    const profile = await api.login(payload);
    setUser(profile);
    setError(null);
    return profile;
  }, []);

  const logout = useCallback(async () => {
    await api.logout();
    await refreshMe();
  }, [refreshMe]);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        error,
        authModalOpen,
        authModalTab,
        openAuthModal,
        closeAuthModal,
        refreshMe,
        claimUsername,
        login,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
