import { useMemo, useState } from 'react';
import { ApiClient, type AuthUser, type GraphSubgraph } from './api/client.js';
import { AskView } from './components/AskView.js';
import { DashboardView } from './components/DashboardView.js';
import { DocumentView } from './components/DocumentView.js';
import { GraphExplorerView } from './components/GraphExplorerView.js';
import { LoginView } from './components/LoginView.js';
import { SearchView } from './components/SearchView.js';

type ActiveTab = 'dashboard' | 'search' | 'ask' | 'graph' | 'document';
type ReturnTab = 'dashboard' | 'search' | 'ask' | 'graph';

export function App() {
  const [token, setToken] = useState<string | null>(() => sessionStorage.getItem('scraper_token'));
  const [user, setUser] = useState<AuthUser | null>(() => {
    const saved = sessionStorage.getItem('scraper_user');
    return saved ? (JSON.parse(saved) as AuthUser) : null;
  });
  const [tab, setTab] = useState<ActiveTab>('dashboard');
  const [returnTab, setReturnTab] = useState<ReturnTab>('search');
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [explorerSubgraph, setExplorerSubgraph] = useState<GraphSubgraph | null>(null);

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
    setExplorerSubgraph(null);
  };

  const openDocumentFrom = (sourceTab: ReturnTab, documentId: string) => {
    setReturnTab(sourceTab);
    setSelectedDocId(documentId);
    setTab('document');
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
          <button
            type="button"
            className={`btn ${tab === 'ask' ? '' : 'btn-secondary'}`}
            onClick={() => setTab('ask')}
          >
            Ask (RAG / GraphRAG)
          </button>
          <button
            type="button"
            className={`btn ${tab === 'graph' ? '' : 'btn-secondary'}`}
            onClick={() => setTab('graph')}
          >
            Graph Explorer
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
          <SearchView client={client} onSelectDocument={(id) => openDocumentFrom('search', id)} />
        )}
        {tab === 'ask' && (
          <AskView
            client={client}
            onSelectDocument={(id) => openDocumentFrom('ask', id)}
            onOpenSubgraph={(subgraph) => {
              setExplorerSubgraph(subgraph);
              setTab('graph');
            }}
          />
        )}
        {tab === 'graph' && (
          <GraphExplorerView
            client={client}
            initialSubgraph={explorerSubgraph}
            onSelectDocument={(id) => openDocumentFrom('graph', id)}
          />
        )}
        {tab === 'document' && selectedDocId && (
          <DocumentView
            client={client}
            documentId={selectedDocId}
            onBack={() => setTab(returnTab)}
          />
        )}
      </main>
    </div>
  );
}
