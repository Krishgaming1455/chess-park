import { Component, Suspense, lazy, type ErrorInfo, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { Layout } from './components/Layout';
import { GamePage } from './pages/GamePage';
import { HomePage } from './pages/HomePage';
import { AuthProvider } from './store/auth';
import { PreferencesProvider } from './store/preferences';

const AboutPage = lazy(() =>
  import('./pages/AboutPage').then((m) => ({ default: m.AboutPage })),
);
const BoardEditorPage = lazy(() =>
  import('./pages/BoardEditorPage').then((m) => ({ default: m.BoardEditorPage })),
);
const BotPage = lazy(() =>
  import('./pages/BotPage').then((m) => ({ default: m.BotPage })),
);
const ChallengePage = lazy(() =>
  import('./pages/ChallengePage').then((m) => ({ default: m.ChallengePage })),
);
const FeedbackPage = lazy(() =>
  import('./pages/FeedbackPage').then((m) => ({ default: m.FeedbackPage })),
);
const FriendsPage = lazy(() =>
  import('./pages/FriendsPage').then((m) => ({ default: m.FriendsPage })),
);
const HandoffPage = lazy(() =>
  import('./pages/HandoffPage').then((m) => ({ default: m.HandoffPage })),
);
const OpeningsPage = lazy(() =>
  import('./pages/OpeningsPage').then((m) => ({ default: m.OpeningsPage })),
);
const ProfilePage = lazy(() =>
  import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })),
);
const ReviewPage = lazy(() =>
  import('./pages/ReviewPage').then((m) => ({ default: m.ReviewPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const TournamentsPage = lazy(() =>
  import('./pages/TournamentsPage').then((m) => ({
    default: m.TournamentsPage,
  })),
);
const TrainerPage = lazy(() =>
  import('./pages/TrainerPage').then((m) => ({ default: m.TrainerPage })),
);

function RouteFallback() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center">
      <Loader2 className="h-6 w-6 animate-spin text-accent" />
    </div>
  );
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class ErrorBoundary extends Component<
  { children: ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Chess Park render error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-surface-bg p-4 text-ink-primary">
          <div className="w-full max-w-md rounded-xl border border-border-subtle bg-surface-panel p-6 text-center space-y-4">
            <h1 className="text-lg font-bold">Something went wrong</h1>
            <p className="text-xs text-ink-secondary break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-hover cursor-pointer"
            >
              Reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  return (
    <PreferencesProvider>
      <AuthProvider>
        <BrowserRouter>
          <ErrorBoundary>
            <Layout>
              <Suspense fallback={<RouteFallback />}>
                <Routes>
                  <Route path="/" element={<HomePage />} />
                  <Route path="/challenge/:id" element={<ChallengePage />} />
                  <Route path="/game/:id" element={<GamePage />} />
                  <Route path="/bot" element={<BotPage />} />
                  <Route path="/openings" element={<OpeningsPage />} />
                  <Route path="/trainer" element={<TrainerPage />} />
                  <Route path="/review" element={<ReviewPage />} />
                  <Route path="/editor" element={<BoardEditorPage />} />
                  <Route path="/tournaments" element={<TournamentsPage />} />
                  <Route path="/tournaments/:id" element={<TournamentsPage />} />
                  <Route path="/friends" element={<FriendsPage />} />
                  <Route path="/handoff" element={<HandoffPage />} />
                  <Route path="/feedback" element={<FeedbackPage />} />
                  <Route path="/profile/:username" element={<ProfilePage />} />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="/about" element={<AboutPage />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Suspense>
            </Layout>
          </ErrorBoundary>
        </BrowserRouter>
      </AuthProvider>
    </PreferencesProvider>
  );
}

export default App;
