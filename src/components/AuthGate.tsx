import { FormEvent, useState } from 'react';
import { Lock, LogIn, ShieldAlert } from 'lucide-react';

interface AuthGateProps {
  onAuthenticated: () => void;
}

export function AuthGate({ onAuthenticated }: AuthGateProps) {
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || submitting) return;

    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ password }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        authenticated?: boolean;
        error?: string;
      };

      if (!res.ok || !data.authenticated) {
        setError(data.error || 'Authentication failed.');
        setSubmitting(false);
        return;
      }

      setPassword('');
      onAuthenticated();
    } catch {
      setError('Could not reach ST Assistant backend.');
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-shell">
      <div className="card auth-card">
        <div className="auth-header">
          <div className="brand-mark">ST</div>
          <div>
            <h1 className="auth-title">ST Assistant</h1>
            <p className="auth-subtitle">
              Protected console · Enter dashboard password
            </p>
          </div>
        </div>

        <form className="auth-form" onSubmit={handleSubmit}>
          <div className="field">
            <label className="field-label" htmlFor="dashboard-password">
              Dashboard Password
            </label>
            <input
              id="dashboard-password"
              type="password"
              className="input"
              placeholder="Enter password..."
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          {error && (
            <div className="wa-error-banner" role="alert">
              <ShieldAlert size={14} />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            className="primary-btn"
            style={{ width: '100%' }}
            disabled={!password || submitting}
          >
            {submitting ? <Lock size={14} /> : <LogIn size={14} />}
            {submitting ? 'Unlocking...' : 'Unlock Dashboard'}
          </button>
        </form>

        <p className="auth-footnote">
          Session is stored in a signed HttpOnly cookie. Set{' '}
          <code>DASHBOARD_PASSWORD</code> in your environment before deploying.
        </p>
      </div>
    </div>
  );
}
