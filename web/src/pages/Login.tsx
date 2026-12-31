import { useState } from 'react';
import { Button, Field, Segmented } from 'stylesheet/react';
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
        <Segmented
          label="Log in or sign up"
          options={[
            { value: 'login', label: 'Log in' },
            { value: 'signup', label: 'Sign up' },
          ]}
          value={mode}
          onChange={(v) => setMode(v === 'signup' ? 'signup' : 'login')}
        />
        <form className="ss-stack" onSubmit={(e) => void submit(e)}>
          <Field
            label="Email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          {mode === 'signup' && (
            <Field
              label="Display name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              required
            />
          )}
          <Field
            label="Password"
            type="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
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
          <Button type="submit" variant="primary" className="ts-full" disabled={busy}>
            {busy ? '…' : mode === 'login' ? 'Log in' : 'Create account'}
          </Button>
        </form>
      </div>
    </div>
  );
}
