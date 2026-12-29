import type {
  ApiErrorBody,
  ChallengeSummary,
  ClaimRequest,
  CompletedGameSummary,
  CreateChallengeRequest,
  FeedbackCategory,
  FeedbackItem,
  FriendRequestSummary,
  FriendsListResponse,
  GameDetail,
  HealthResponse,
  LobbySnapshot,
  LoginRequest,
  PublicProfile,
  SaveBotGameRequest,
  UserProfile,
} from '../types/contracts';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

const REQUEST_TIMEOUT_MS = 10_000;

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const normalized = path.startsWith('/api/')
    ? path
    : `/api/v1${path.startsWith('/') ? path : `/${path}`}`;
  return request<T>(normalized, init);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const controller = init.signal ? null : new AbortController();
  const timeoutId =
    controller !== null
      ? window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
      : null;

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers,
      credentials: 'include',
      signal: init.signal ?? controller?.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError(
        408,
        'REQUEST_TIMEOUT',
        'Request timed out. Please check your connection and try again.'
      );
    }
    throw err;
  } finally {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
    }
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const errBody = parsed as Partial<ApiErrorBody> | null;
    const code = errBody?.error?.code ?? `HTTP_${response.status}`;
    const message =
      errBody?.error?.message ?? (response.statusText || 'Request failed');
    throw new ApiError(response.status, code, message);
  }

  return parsed as T;
}

export const api = {
  health(): Promise<HealthResponse> {
    return request<HealthResponse>('/api/v1/health');
  },

  getMe(): Promise<UserProfile> {
    return request<UserProfile>('/api/v1/me');
  },

  claimUsername(payload: ClaimRequest): Promise<UserProfile> {
    const body: ClaimRequest = { username: payload.username.trim() };
    if (payload.password && payload.password.length > 0) {
      body.password = payload.password;
    }
    return request<UserProfile>('/api/v1/auth/claim', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  login(payload: LoginRequest): Promise<UserProfile> {
    return request<UserProfile>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        username: payload.username.trim(),
        password: payload.password,
      }),
    });
  },

  logout(): Promise<void> {
    return request<void>('/api/v1/auth/logout', {
      method: 'POST',
    });
  },

  createHandoff(redirectPath?: string) {
    return request<import('../types/contracts').CreatedHandoff>(
      '/api/v1/auth/handoff',
      {
        method: 'POST',
        body: JSON.stringify({ redirectPath }),
      }
    );
  },

  redeemHandoff(payload: { token?: string; code?: string }) {
    return request<import('../types/contracts').RedeemHandoffResponse>(
      '/api/v1/auth/handoff/redeem',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  getMyActiveGames() {
    return request<import('../types/contracts').ActiveGameSummary[]>(
      '/api/v1/games/my-active'
    );
  },

  getLobby(): Promise<LobbySnapshot> {
    return request<LobbySnapshot>('/api/v1/lobby');
  },

  createChallenge(payload: CreateChallengeRequest): Promise<ChallengeSummary> {
    return request<ChallengeSummary>('/api/v1/challenges', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getChallenge(id: string): Promise<ChallengeSummary> {
    return request<ChallengeSummary>(
      `/api/v1/challenges/${encodeURIComponent(id)}`
    );
  },

  acceptChallenge(id: string): Promise<{ gameId: string }> {
    return request<{ gameId: string }>(
      `/api/v1/challenges/${encodeURIComponent(id)}/accept`,
      { method: 'POST' }
    );
  },

  cancelChallenge(id: string): Promise<void> {
    return request<void>(`/api/v1/challenges/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getGame(id: string): Promise<GameDetail> {
    return request<GameDetail>(`/api/v1/games/${encodeURIComponent(id)}`);
  },

  searchGamesByFen(fen: string): Promise<CompletedGameSummary[]> {
    return request<CompletedGameSummary[]>(
      `/api/v1/games/search-fen?fen=${encodeURIComponent(fen)}`
    );
  },

  saveBotGame(payload: SaveBotGameRequest): Promise<{ gameId: string }> {
    return request<{ gameId: string }>('/api/v1/games/bot', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  shareGame(
    id: string,
    shared = true
  ): Promise<{ gameId: string; isShared: boolean }> {
    return request<{ gameId: string; isShared: boolean }>(
      `/api/v1/games/${encodeURIComponent(id)}/share`,
      {
        method: 'POST',
        body: JSON.stringify({ shared }),
      }
    );
  },

  getUserProfile(username: string, limit?: number): Promise<PublicProfile> {
    const qs =
      limit !== undefined ? `?limit=${encodeURIComponent(String(limit))}` : '';
    return request<PublicProfile>(
      `/api/v1/users/${encodeURIComponent(username)}${qs}`
    );
  },

  getFriends(): Promise<FriendsListResponse> {
    return request<FriendsListResponse>('/api/v1/friends');
  },

  sendFriendRequest(username: string): Promise<FriendRequestSummary> {
    return request<FriendRequestSummary>('/api/v1/friends/request', {
      method: 'POST',
      body: JSON.stringify({ username: username.trim() }),
    });
  },

  acceptFriendRequest(id: string): Promise<FriendRequestSummary> {
    return request<FriendRequestSummary>(
      `/api/v1/friends/${encodeURIComponent(id)}/accept`,
      { method: 'POST' }
    );
  },

  declineFriendRequest(id: string): Promise<FriendRequestSummary> {
    return request<FriendRequestSummary>(
      `/api/v1/friends/${encodeURIComponent(id)}/decline`,
      { method: 'POST' }
    );
  },

  removeFriend(id: string): Promise<void> {
    return request<void>(`/api/v1/friends/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  listFeedback(status?: 'open' | 'resolved'): Promise<FeedbackItem[]> {
    const qs = status ? `?status=${status}` : '';
    return request<FeedbackItem[]>(`/api/v1/feedback${qs}`);
  },

  async submitFeedback(params: {
    category: FeedbackCategory;
    message: string;
    pageUrl?: string;
    image?: File | null;
  }): Promise<FeedbackItem> {
    const form = new FormData();
    form.append('category', params.category);
    form.append('message', params.message);
    if (params.pageUrl) form.append('pageUrl', params.pageUrl);
    if (params.image) form.append('image', params.image);

    const res = await fetch('/api/v1/feedback', {
      method: 'POST',
      credentials: 'include',
      body: form,
    });
    if (!res.ok) {
      let msg = `Request failed (${res.status})`;
      try {
        const body = (await res.json()) as { error?: { message?: string } };
        if (body.error?.message) msg = body.error.message;
      } catch {
        // ignore
      }
      throw new ApiError(res.status, 'FEEDBACK_ERROR', msg);
    }
    return (await res.json()) as FeedbackItem;
  },

  resolveFeedback(id: string, note?: string): Promise<FeedbackItem> {
    return request<FeedbackItem>(
      `/api/v1/feedback/${encodeURIComponent(id)}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify({ note: note?.trim() || undefined }),
      }
    );
  },

  reopenFeedback(id: string): Promise<FeedbackItem> {
    return request<FeedbackItem>(
      `/api/v1/feedback/${encodeURIComponent(id)}/reopen`,
      { method: 'POST' }
    );
  },

  getBotEngines(): Promise<{ patriciaAvailable: boolean }> {
    return request<{ patriciaAvailable: boolean }>('/api/v1/bots/engines');
  },

  getPatriciaMove(payload: {
    fen?: string;
    moves: string[];
    level: number;
    movetimeMs?: number;
  }): Promise<{
    uci: string;
    evalCp: number | null;
    evalMate: number | null;
    engine: string;
  }> {
    return request('/api/v1/bots/patricia/move', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  contributeCommunityPuzzles(
    puzzles: {
      fenBefore: string;
      playedUci: string;
      bestUci: string;
      phase: 'opening' | 'middlegame' | 'endgame';
      moveNumber: number;
      classification: string;
      refutationLine?: string;
      oppLastFrom?: string;
      oppLastTo?: string;
    }[],
  ): Promise<{ accepted: number; totalCount: number }> {
    return request('/api/v1/trainer/community-puzzles', {
      method: 'POST',
      body: JSON.stringify({ puzzles }),
    });
  },

  listCommunityPuzzles(
    phase: 'all' | 'opening' | 'middlegame' | 'endgame' = 'all',
    limit = 60,
    options?: { minRating?: number; maxRating?: number; theme?: string },
  ): Promise<{
    totalCount: number;
    puzzles: {
      id: string;
      ply: number;
      moveNumber: number;
      color: 'w' | 'b';
      phase: 'opening' | 'middlegame' | 'endgame';
      fenBefore: string;
      oppLastMove?: [string, string] | null;
      playedSan: string;
      playedUci: string;
      bestSan: string;
      bestUci: string;
      classification: string;
      refutationLine: string;
      rating?: number;
      themes?: string;
    }[];
  }> {
    const params = new URLSearchParams({ phase, limit: String(limit) });
    if (options?.minRating !== undefined) {
      params.set('minRating', String(options.minRating));
    }
    if (options?.maxRating !== undefined) {
      params.set('maxRating', String(options.maxRating));
    }
    if (options?.theme) {
      params.set('theme', options.theme);
    }
    return request(`/api/v1/trainer/community-puzzles?${params.toString()}`);
  },

  updateLinkedProfiles(payload: {
    chesscomUsername?: string | null;
    lichessUsername?: string | null;
  }): Promise<UserProfile> {
    return request<UserProfile>('/api/v1/me/linked-profiles', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
