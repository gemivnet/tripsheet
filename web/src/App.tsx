import { useEffect, useState } from 'react';
import { api, type User } from './api.js';
import { LoginPage } from './pages/Login.js';
import { TripsPage } from './pages/Trips.js';
import { TripEditorPage } from './pages/TripEditor.js';
import { TopBar } from './components/frame.js';
import { Notes } from 'stylesheet/react';
import { DevToolbar } from './components/DevToolbar.js';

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

  const logout = (): void =>
    void api.logout().then(() => {
      setUser(null);
      setView({ kind: 'trips' });
    });

  return (
    <>
      {!user ? (
        <LoginPage onSignedIn={setUser} />
      ) : view.kind === 'trip' ? (
        <>
          <TripEditorPage
            tripIdOrSlug={view.id}
            user={user}
            onBack={() => setView({ kind: 'trips' })}
            onLogout={logout}
          />
          <DevToolbar />
        </>
      ) : (
        <div className="ts-app">
          <div className="ts-main">
            <div className="ss-page ts-page">
              <TopBar
                user={user}
                atHome
                onHome={() => setView({ kind: 'trips' })}
                onLogout={logout}
              />
              <TripsPage onOpen={(id) => setView({ kind: 'trip', id })} />
            </div>
          </div>
          <DevToolbar />
        </div>
      )}
      <Notes />
    </>
  );
}
