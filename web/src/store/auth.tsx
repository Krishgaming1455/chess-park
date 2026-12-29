import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { api, ApiError } from '../services/api';
import { wsClient } from '../services/ws';
import type {
  ClaimRequest,
  LoginRequest,
  RedeemHandoffResponse,
  UserProfile,
} from '../types/contracts';

export type AuthModalTab = 'claim' | 'login';

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  error: string | null;
  authModalOpen: boolean;
  authModalTab: AuthModalTab;
  switchDeviceOpen: boolean;
  switchRedirectPath: string;
  switchInitialTab: 'send' | 'receive';
  openAuthModal: (tab?: AuthModalTab) => void;
  closeAuthModal: () => void;
  openSwitchDevice: (opts?: {
    redirectPath?: string;
    tab?: 'send' | 'receive';
  }) => void;
  closeSwitchDevice: () => void;
  refreshMe: () => Promise<void>;
  claimUsername: (payload: ClaimRequest) => Promise<UserProfile>;
  login: (payload: LoginRequest) => Promise<UserProfile>;
  logout: () => Promise<void>;
  redeemHandoff: (payload: {
    token?: string;
    code?: string;
  }) => Promise<RedeemHandoffResponse>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState<boolean>(false);
  const [authModalTab, setAuthModalTab] = useState<AuthModalTab>('claim');
  const [switchDeviceOpen, setSwitchDeviceOpen] = useState<boolean>(false);
  const [switchRedirectPath, setSwitchRedirectPath] = useState<string>('/');
  const [switchInitialTab, setSwitchInitialTab] = useState<'send' | 'receive'>(
    'send'
  );
  const lastUserIdRef = useRef<string | null>(null);

  const syncUserAndWs = useCallback((profile: UserProfile | null) => {
    const prevId = lastUserIdRef.current;
    const nextId = profile?.id ?? null;
    lastUserIdRef.current = nextId;
    setUser(profile);
    if (prevId && nextId && prevId !== nextId && wsClient.getStatus() !== 'disconnected') {
      wsClient.reconnect();
    }
  }, []);

  const refreshMe = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const profile = await api.getMe();
      syncUserAndWs(profile);
    } catch (err) {
      const message =
        err instanceof ApiError
          ? err.message
          : 'Unable to reach Chess Park server.';
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [syncUserAndWs]);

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

  const openSwitchDevice = useCallback(
    (opts?: { redirectPath?: string; tab?: 'send' | 'receive' }) => {
      setSwitchRedirectPath(opts?.redirectPath || '/');
      setSwitchInitialTab(opts?.tab || 'send');
      setSwitchDeviceOpen(true);
    },
    []
  );

  const closeSwitchDevice = useCallback(() => {
    setSwitchDeviceOpen(false);
  }, []);

  const claimUsername = useCallback(
    async (payload: ClaimRequest) => {
      const profile = await api.claimUsername(payload);
      syncUserAndWs(profile);
      setError(null);
      return profile;
    },
    [syncUserAndWs]
  );

  const login = useCallback(
    async (payload: LoginRequest) => {
      const profile = await api.login(payload);
      syncUserAndWs(profile);
      setError(null);
      return profile;
    },
    [syncUserAndWs]
  );

  const logout = useCallback(async () => {
    await api.logout();
    await refreshMe();
  }, [refreshMe]);

  const redeemHandoff = useCallback(
    async (payload: { token?: string; code?: string }) => {
      const res = await api.redeemHandoff(payload);
      syncUserAndWs(res.user);
      setError(null);
      return res;
    },
    [syncUserAndWs]
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        error,
        authModalOpen,
        authModalTab,
        switchDeviceOpen,
        switchRedirectPath,
        switchInitialTab,
        openAuthModal,
        closeAuthModal,
        openSwitchDevice,
        closeSwitchDevice,
        refreshMe,
        claimUsername,
        login,
        logout,
        redeemHandoff,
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
