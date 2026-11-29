import { useMemo, useState } from 'react';
import { ApiClient, type AuthUser } from './api/client.js';
import { DashboardView } from './components/DashboardView.js';
import { DocumentView } from './components/DocumentView.js';
import { LoginView } from './components/LoginView.js';
import { SearchView } from './components/SearchView.js';

type ActiveTab = 'dashboard' | 'search' | 'document';

export function App() {
  const [token, setToken] = useState<string | null>(() => sessionStorage.getItem('scraper_token'));
  const [user, setUser] = useState<AuthUser | null>(() => {
    const saved = sessionStorage.getItem('scraper_user');
    return saved ? (JSON.parse(saved) as AuthUser) : null;
  });
  const [tab, setTab] = useState<ActiveTab>('dashboard');
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);

  const client = useMemo(() => new ApiClient('/api', token), [token]);

  const handleAuthenticated = (nextToken: string, nextUser: AuthUser) => {
    sessionStorage.setItem('scraper_token', nextToken);
    sessionStorage.setItem('scraper_user', JSON.stringify(nextUser));
    setToken(nextToken);
    setUser(nextUser);
    setTab('dashboard');
  };

  const handleSignOut = () => {
    sessionStorage.removeItem('scraper_token');
    sessionStorage.removeItem('scraper_user');
    setToken(null);
    setUser(null);
    setSelectedDocId(null);
  };

  if (!token || !user) {
    return <LoginView onAuthenticated={handleAuthenticated} />;
  }

  return (
    <div>
      <header className="topbar">
        <div className="topbar-nav">
          <strong>Distributed Web Scraper</strong>
          <button
            type="button"
            className={`btn ${tab === 'dashboard' ? '' : 'btn-secondary'}`}
            onClick={() => setTab('dashboard')}
          >
            Dashboard
          </button>
          <button
            type="button"
            className={`btn ${tab === 'search' ? '' : 'btn-secondary'}`}
            onClick={() => setTab('search')}
          >
            Search &amp; Browse
          </button>
        </div>

        <div className="topbar-nav">
          <span>{user.email}</span>
          <span className={`badge ${user.role === 'admin' ? 'badge-admin' : ''}`}>
            {user.role.toUpperCase()}
          </span>
          <button type="button" className="btn btn-secondary" onClick={handleSignOut}>
            Sign Out
          </button>
        </div>
      </header>

      <main className="container">
        {tab === 'dashboard' && <DashboardView client={client} user={user} />}
        {tab === 'search' && (
          <SearchView
            client={client}
            onSelectDocument={(id) => {
              setSelectedDocId(id);
              setTab('document');
            }}
          />
        )}
        {tab === 'document' && selectedDocId && (
          <DocumentView
            client={client}
            documentId={selectedDocId}
            onBack={() => setTab('search')}
          />
        )}
      </main>
    </div>
  );
}
