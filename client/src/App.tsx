import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api/client';
import { AskMatchPanel } from './components/AskMatchPanel';
import { AuthPanel } from './components/AuthPanel';
import { BallFeed } from './components/BallFeed';
import { ChatPanel } from './components/ChatPanel';
import { PredictionsPanel } from './components/PredictionsPanel';
import { Scoreboard } from './components/Scoreboard';
import type {
  BallRecord,
  ChatMessage,
  ConnectionStatus,
  LeaderboardEntry,
  MatchSummary,
  PredictionRecord,
  User,
} from './types';
import { useMatchSocket } from './ws/useMatchSocket';

type MobileTab = 'feed' | 'predict' | 'chat' | 'ask';
type SideTab = 'predict' | 'chat' | 'ask';

const STORAGE_TOKEN = 'kb_token';
const STORAGE_USER = 'kb_user';

function loadStoredAuth(): { token: string | null; user: User | null } {
  try {
    const token = localStorage.getItem(STORAGE_TOKEN);
    const rawUser = localStorage.getItem(STORAGE_USER);
    const user = rawUser ? (JSON.parse(rawUser) as User) : null;
    if (token && user) return { token, user };
  } catch {
    // ignore storage parse failure
  }
  return { token: null, user: null };
}

function mergeBalls(prev: BallRecord[], incoming: BallRecord): BallRecord[] {
  const idx = prev.findIndex((b) => b.seq === incoming.seq);
  if (idx !== -1) {
    const copy = [...prev];
    copy[idx] = { ...copy[idx], ...incoming, commentary: incoming.commentary ?? copy[idx].commentary };
    return copy;
  }
  const next = [...prev, incoming];
  next.sort((a, b) => a.seq - b.seq);
  return next.slice(-250);
}

export function App() {
  const initialAuth = loadStoredAuth();
  const [token, setToken] = useState<string | null>(initialAuth.token);
  const [user, setUser] = useState<User | null>(initialAuth.user);
  const [showAuth, setShowAuth] = useState(false);

  const [matchId, setMatchId] = useState('demo');
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [match, setMatch] = useState<MatchSummary | null>(null);
  const [balls, setBalls] = useState<BallRecord[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [myPredictions, setMyPredictions] = useState<PredictionRecord[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);

  const [loadingMatch, setLoadingMatch] = useState(true);
  const [matchError, setMatchError] = useState<string | null>(null);
  const [loadingBalls, setLoadingBalls] = useState(true);
  const [ballsError, setBallsError] = useState<string | null>(null);
  const [loadingLeaderboard, setLoadingLeaderboard] = useState(true);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null);
  const [loadingChat, setLoadingChat] = useState(true);
  const [chatError, setChatError] = useState<string | null>(null);

  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('reconnecting');
  const [activeTab, setActiveTab] = useState<MobileTab>('feed');
  const [simulating, setSimulating] = useState(false);

  const lastSeenSeqRef = useRef(0);

  const loadMatches = useCallback(async () => {
    setLoadingMatch(true);
    setMatchError(null);
    try {
      const res = await api.getMatches();
      setMatches(res.matches);
      const selected = res.matches.find((m) => m.id === matchId) ?? res.matches[0] ?? null;
      setMatch(selected);
    } catch (err) {
      setMatchError(err instanceof ApiError ? err.message : 'Failed to load match');
    } finally {
      setLoadingMatch(false);
    }
  }, [matchId]);

  const loadBalls = useCallback(async () => {
    setLoadingBalls(true);
    setBallsError(null);
    try {
      const res = await api.getBalls(matchId, 0);
      const recent = res.balls.slice(-250);
      setBalls(recent);
      if (recent.length > 0) {
        const maxSeq = recent[recent.length - 1].seq;
        if (maxSeq > lastSeenSeqRef.current) {
          lastSeenSeqRef.current = maxSeq;
        }
      }
    } catch (err) {
      setBallsError(err instanceof ApiError ? err.message : 'Failed to load ball feed');
    } finally {
      setLoadingBalls(false);
    }
  }, [matchId]);

  const loadLeaderboard = useCallback(async () => {
    setLoadingLeaderboard(true);
    setLeaderboardError(null);
    try {
      const res = await api.getLeaderboard(matchId);
      setLeaderboard(res.leaderboard);
    } catch (err) {
      setLeaderboardError(err instanceof ApiError ? err.message : 'Failed to load leaderboard');
    } finally {
      setLoadingLeaderboard(false);
    }
  }, [matchId]);

  const loadChat = useCallback(async () => {
    setLoadingChat(true);
    setChatError(null);
    try {
      const res = await api.getChat(matchId);
      setChatMessages(res.messages);
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : 'Failed to load chat');
    } finally {
      setLoadingChat(false);
    }
  }, [matchId]);

  const loadMyPredictions = useCallback(async () => {
    if (!token) {
      setMyPredictions([]);
      return;
    }
    try {
      const res = await api.getMyPredictions(matchId, token);
      setMyPredictions(res.predictions);
    } catch {
      // ignore if token expired
    }
  }, [matchId, token]);

  useEffect(() => {
    lastSeenSeqRef.current = 0;
    void loadMatches();
    void loadBalls();
    void loadLeaderboard();
    void loadChat();
  }, [loadMatches, loadBalls, loadLeaderboard, loadChat]);

  useEffect(() => {
    void loadMyPredictions();
  }, [loadMyPredictions]);

  useMatchSocket({
    matchId,
    lastSeenSeqRef,
    onStatusChange: setConnectionStatus,
    onBall: useCallback((ball: BallRecord) => {
      setBalls((prev) => mergeBalls(prev, ball));
    }, []),
    onCommentary: useCallback((seq: number, commentary: string) => {
      setBalls((prev) =>
        prev.map((b) => (b.seq === seq ? { ...b, commentary } : b))
      );
    }, []),
    onChat: useCallback((message: ChatMessage) => {
      setChatMessages((prev) => {
        if (prev.some((m) => m.id === message.id)) return prev;
        return [...prev, message].slice(-80);
      });
    }, []),
    onLeaderboard: useCallback((nextBoard: LeaderboardEntry[]) => {
      setLeaderboard(nextBoard);
      void loadMyPredictions();
    }, [loadMyPredictions]),
    onMatchUpdate: useCallback((updated: MatchSummary) => {
      setMatch((prev) => {
        if (prev && prev.currentCycle !== updated.currentCycle) {
          void loadMyPredictions();
        }
        return updated;
      });
    }, [loadMyPredictions]),
  });

  const handleAuthSuccess = (newToken: string, newUser: User) => {
    localStorage.setItem(STORAGE_TOKEN, newToken);
    localStorage.setItem(STORAGE_USER, JSON.stringify(newUser));
    setToken(newToken);
    setUser(newUser);
    setShowAuth(false);
  };

  const handleLogout = () => {
    localStorage.removeItem(STORAGE_TOKEN);
    localStorage.removeItem(STORAGE_USER);
    setToken(null);
    setUser(null);
    setMyPredictions([]);
  };

  const handleSimulate = async () => {
    if (!token) return;
    setSimulating(true);
    try {
      await api.simulateNextBall(matchId, token);
    } catch {
      // ignore; match state updates via WS
    } finally {
      setSimulating(false);
    }
  };

  const sideTab: SideTab = activeTab === 'feed' ? 'predict' : activeTab;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand-group">
            <span className="brand-mark" aria-hidden="true">🏏</span>
            <div>
              <h1 className="brand-title">Krikbuzz Live</h1>
              <p className="brand-sub">Real-time Cricket Match Centre</p>
            </div>
          </div>

          <div className="topbar-actions">
            {matches.length > 1 && (
              <label className="match-select-label">
                <span className="sr-only">Select match</span>
                <select
                  value={matchId}
                  onChange={(e) => setMatchId(e.target.value)}
                  className="match-select"
                >
                  {matches.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.teamA} vs {m.teamB}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <span
              className={`status-pill status-${connectionStatus}`}
              role="status"
              aria-live="polite"
            >
              <span className="status-dot" aria-hidden="true" />
              {connectionStatus === 'live'
                ? 'Live'
                : connectionStatus === 'reconnecting'
                  ? 'Reconnecting'
                  : 'Offline'}
            </span>

            {user ? (
              <div className="user-pill">
                <span>
                  {user.name}
                  {user.role === 'admin' && <em className="role-tag">ADMIN</em>}
                </span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={handleLogout}>
                  Log out
                </button>
              </div>
            ) : (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowAuth(true)}>
                Sign in
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="main-container">
        <Scoreboard
          match={match}
          balls={balls}
          loading={loadingMatch}
          error={matchError}
          onRetry={() => void loadMatches()}
          user={user}
          onSimulate={() => void handleSimulate()}
          simulating={simulating}
        />

        <nav className="mobile-tabs" role="tablist" aria-label="Match centre sections">
          {(
            [
              { id: 'feed', label: 'Ball Feed' },
              { id: 'predict', label: 'Predict' },
              { id: 'chat', label: 'Fan Chat' },
              { id: 'ask', label: 'Ask Match' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`tab-btn ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        <div className="workspace-grid">
          <section
            className={`card panel-card feed-pane ${activeTab === 'feed' ? 'mobile-active' : 'mobile-hidden'}`}
            aria-label="Ball-by-ball live feed"
          >
            <div className="card-header">
              <h2>Ball-by-Ball Commentary</h2>
              <span className="muted">Last seq #{lastSeenSeqRef.current}</span>
            </div>
            <BallFeed
              balls={balls}
              loading={loadingBalls}
              error={ballsError}
              onRetry={() => void loadBalls()}
            />
          </section>

          <section
            className={`card panel-card side-pane ${activeTab !== 'feed' ? 'mobile-active' : 'mobile-hidden'}`}
            aria-label="Interactive fan hub"
          >
            <div className="desktop-side-tabs" role="tablist" aria-label="Fan engagement panels">
              {(
                [
                  { id: 'predict', label: 'Predictions & Board' },
                  { id: 'chat', label: 'Fan Chat' },
                  { id: 'ask', label: 'Ask the Match' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={sideTab === tab.id}
                  className={`tab-btn ${sideTab === tab.id ? 'active' : ''}`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {sideTab === 'predict' && (
              <PredictionsPanel
                match={match}
                user={user}
                token={token}
                myPredictions={myPredictions}
                leaderboard={leaderboard}
                loadingLeaderboard={loadingLeaderboard}
                leaderboardError={leaderboardError}
                onRetryLeaderboard={() => void loadLeaderboard()}
                onPredictionCreated={(pred) => setMyPredictions((prev) => [...prev, pred])}
                onRequireAuth={() => setShowAuth(true)}
              />
            )}

            {sideTab === 'chat' && (
              <ChatPanel
                matchId={matchId}
                user={user}
                token={token}
                messages={chatMessages}
                loading={loadingChat}
                error={chatError}
                onRetry={() => void loadChat()}
                onRequireAuth={() => setShowAuth(true)}
              />
            )}

            {sideTab === 'ask' && (
              <AskMatchPanel
                matchId={matchId}
                user={user}
                token={token}
                onRequireAuth={() => setShowAuth(true)}
              />
            )}
          </section>
        </div>
      </main>

      {showAuth && (
        <AuthPanel onSuccess={handleAuthSuccess} onClose={() => setShowAuth(false)} />
      )}
    </div>
  );
}
export default App;
