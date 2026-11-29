import { useState, type FormEvent } from 'react';
import { ApiClient, type AuthUser } from '../api/client.js';

interface LoginViewProps {
  readonly onAuthenticated: (token: string, user: AuthUser) => void;
}

export function LoginView({ onAuthenticated }: LoginViewProps) {
  const [email, setEmail] = useState('admin@example.com');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const client = new ApiClient('/api');
      const result = await client.login(email, password);
      onAuthenticated(result.token, result.user);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="container" style={{ maxWidth: 440, marginTop: '4rem' }}>
      <div className="card">
        <h1 style={{ marginTop: 0 }}>Distributed Web Scraper</h1>
        <p style={{ color: '#475569' }}>
          Sign in as an <strong>admin</strong> (start crawls &amp; retry DLQ) or{' '}
          <strong>viewer</strong> (read-only dashboard, search, and version history).
        </p>

        {error && <div className="error-box">{error}</div>}

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="field" style={{ marginBottom: '0.85rem' }}>
            <label htmlFor="email">Email</label>
            <input
              id="email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="field" style={{ marginBottom: '1rem' }}>
            <label htmlFor="password">Password</label>
            <input
              id="password"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter password from .env"
            />
          </div>

          <button className="btn" type="submit" disabled={submitting} style={{ width: '100%' }}>
            {submitting ? 'Signing in...' : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  );
}
