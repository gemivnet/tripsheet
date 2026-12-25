import { useEffect, useState } from 'react';
import { api, type User } from './api.js';
import { LoginPage } from './pages/Login.js';
import { TripsPage } from './pages/Trips.js';
import { TripEditorPage } from './pages/TripEditor.js';
import { Avatar } from './components/shared.js';
import { DevToolbar } from './components/DevToolbar.js';
import { ToastProvider } from './components/Toast.js';

type View = { kind: 'trips' } | { kind: 'trip'; id: number | string };

/**
 * Decide which view to mount on first load (and on browser back/forward)
 * by looking at the URL pathname. `/t/<slug>` opens that trip; anything
 * else falls back to the trips index. We accept the slug as the trip
 * locator both in the URL and in /api/trips/:id, so the SPA can fetch
 * the trip without first translating slug → numeric id.
 */
function viewFromPath(): View {
  const m = /^\/t\/([0-9A-Za-z]+)\/?$/.exec(window.location.pathname);
  if (m) return { kind: 'trip', id: m[1] };
  return { kind: 'trips' };
}

function pushView(v: View): void {
  const target = v.kind === 'trip' ? `/t/${v.id}` : '/';
  if (window.location.pathname !== target) {
    window.history.pushState({}, '', target);
  }
}

export function App(): JSX.Element {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [view, setViewState] = useState<View>(viewFromPath);

  // Single setter that also keeps the address bar in sync. Browser back/
  // forward triggers popstate, which re-reads the URL into state.
  const setView = (v: View): void => {
    pushView(v);
    setViewState(v);
  };

  useEffect(() => {
    const onPop = (): void => setViewState(viewFromPath());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    api
      .me()
      .then((r) => setUser(r.user))
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div />;
  if (!user) {
    return (
      <ToastProvider>
        <LoginPage onSignedIn={setUser} />
      </ToastProvider>
    );
  }

  if (view.kind === 'trip') {
    return (
      <ToastProvider>
        <TripEditorPage
          tripIdOrSlug={view.id}
          user={user}
          onBack={() => setView({ kind: 'trips' })}
          onLogout={() =>
            void api.logout().then(() => {
              setUser(null);
              setView({ kind: 'trips' });
            })
          }
        />
        <DevToolbar />
      </ToastProvider>
    );
  }

  return (
    <ToastProvider>
      <div className="ts-app">
        <header className="ts-header">
          <div className="ts-brand">
            <span className="ts-mark" aria-hidden="true">
              t
            </span>
            Tripsheet
          </div>

          <div className="ts-grow" />

          <div className="ss-row">
            <Avatar name={user.display_name} userId={user.id} size={30} />
            <span className="ss-small">{user.display_name}</span>
            <button
              onClick={() =>
                void api.logout().then(() => {
                  setUser(null);
                })
              }
              title="Log out"
              className="ss-btn ss-btn-sm ss-btn-ghost"
            >
              Log out
            </button>
          </div>
        </header>

        <div className="ts-main">
          <TripsPage onOpen={(id) => setView({ kind: 'trip', id })} />
        </div>
        <DevToolbar />
      </div>
    </ToastProvider>
  );
}
