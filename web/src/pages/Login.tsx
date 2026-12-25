import { useState } from 'react';
import { api, type User } from '../api.js';

export function LoginPage({ onSignedIn }: { onSignedIn: (u: User) => void }): JSX.Element {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res =
        mode === 'login'
          ? await api.login({ email, password })
          : await api.signup({ email, display_name: displayName, password });
      onSignedIn(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ts-auth">
      <div className="ss-panel ss-stack">
        <div className="ts-brand">
          <span className="ts-mark" aria-hidden="true">
            t
          </span>
          <h1 className="ts-h2">tripsheet</h1>
        </div>
        <div className="ss-seg" role="group" aria-label="Log in or sign up">
          <button type="button" aria-pressed={mode === 'login'} onClick={() => setMode('login')}>
            Log in
          </button>
          <button type="button" aria-pressed={mode === 'signup'} onClick={() => setMode('signup')}>
            Sign up
          </button>
        </div>
        <form className="ss-stack" onSubmit={(e) => void submit(e)}>
          <input
            className="ss-input"
            type="email"
            placeholder="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          {mode === 'signup' && (
            <input
              className="ss-input"
              type="text"
              placeholder="display name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              required
            />
          )}
          <input
            className="ss-input"
            type="password"
            placeholder="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={mode === 'signup' ? 8 : 1}
            required
          />
          {error && (
            <p className="ss-error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="ss-btn ss-btn-primary ts-full" disabled={busy}>
            {busy ? '…' : mode === 'login' ? 'Log in' : 'Create account'}
          </button>
        </form>
      </div>
    </div>
  );
}
