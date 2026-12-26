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
  InningsSummaryRecord,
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
const STORAGE_WICKET_ALERTS = 'kb_wicket_alerts';

function cacheKey(kind: 'match' | 'balls' | 'summaries', matchId: string): string {
  return `kb_offline_${kind}_${matchId}`;
}

function readOfflineCache<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeOfflineCache(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore quota errors
  }
}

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
  const [summaries, setSummaries] = useState<InningsSummaryRecord[]>([]);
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
  const [offlineCacheNotice, setOfflineCacheNotice] = useState(false);
  const [wicketBanner, setWicketBanner] = useState<string | null>(null);
  const [wicketAlertsEnabled, setWicketAlertsEnabled] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_WICKET_ALERTS) === 'true';
    } catch {
      return false;
    }
  });
  const [activeTab, setActiveTab] = useState<MobileTab>('feed');
  const [simulating, setSimulating] = useState(false);

  const lastSeenSeqRef = useRef(0);
  const initialHydratedSeqRef = useRef(0);

  const notifyWicket = useCallback(
    (ball: BallRecord) => {
      const msg = `WICKET! ${ball.batter} out (${ball.wicketType ?? 'out'}) off ${ball.bowler}`;
      setWicketBanner(msg);
      window.setTimeout(() => {
        setWicketBanner((prev) => (prev === msg ? null : prev));
      }, 6000);

      if (
        !wicketAlertsEnabled ||
        typeof Notification === 'undefined' ||
        Notification.permission !== 'granted'
      ) {
        return;
      }

      if ('serviceWorker' in navigator) {
        void navigator.serviceWorker.ready
          .then((reg) =>
            reg.showNotification('Krikbuzz Live — Wicket!', {
              body: msg,
              icon: '/icon.svg',
              tag: `wicket-${ball.seq}`,
            })
          )
          .catch(() => new Notification('Krikbuzz Live — Wicket!', { body: msg }));
      } else {
        new Notification('Krikbuzz Live — Wicket!', { body: msg });
      }
    },
    [wicketAlertsEnabled]
  );

  const toggleWicketAlerts = async () => {
    if (wicketAlertsEnabled) {
      localStorage.setItem(STORAGE_WICKET_ALERTS, 'false');
      setWicketAlertsEnabled(false);
      return;
    }

    if (typeof Notification === 'undefined') {
      setWicketBanner('Browser notifications are not supported here; in-app wicket alerts stay active.');
      return;
    }

    const permission =
      Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
    if (permission === 'granted') {
      localStorage.setItem(STORAGE_WICKET_ALERTS, 'true');
      setWicketAlertsEnabled(true);
    } else {
      setWicketBanner('Notification permission denied; in-app wicket alerts will still appear.');
    }
  };

  const loadMatches = useCallback(async () => {
    setLoadingMatch(true);
    setMatchError(null);
    try {
      const res = await api.getMatches();
      setMatches(res.matches);
      const selected = res.matches.find((m) => m.id === matchId) ?? res.matches[0] ?? null;
      setMatch(selected);
      if (selected) {
        writeOfflineCache(cacheKey('match', matchId), selected);
      }
      setOfflineCacheNotice(false);
    } catch (err) {
      const cached = readOfflineCache<MatchSummary>(cacheKey('match', matchId));
      if (cached) {
        setMatch(cached);
        setMatches([cached]);
        setOfflineCacheNotice(true);
      } else {
        setMatchError(err instanceof ApiError ? err.message : 'Failed to load match');
      }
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
      writeOfflineCache(cacheKey('balls', matchId), recent);
      if (recent.length > 0) {
        const maxSeq = recent[recent.length - 1].seq;
        if (maxSeq > lastSeenSeqRef.current) {
          lastSeenSeqRef.current = maxSeq;
        }
        initialHydratedSeqRef.current = Math.max(initialHydratedSeqRef.current, maxSeq);
      }
    } catch (err) {
      const cached = readOfflineCache<BallRecord[]>(cacheKey('balls', matchId));
      if (cached && cached.length > 0) {
        setBalls(cached);
        setOfflineCacheNotice(true);
      } else {
        setBallsError(err instanceof ApiError ? err.message : 'Failed to load ball feed');
      }
    } finally {
      setLoadingBalls(false);
    }
  }, [matchId]);

  const loadSummaries = useCallback(async () => {
    try {
      const res = await api.getSummaries(matchId);
      setSummaries(res.summaries);
      writeOfflineCache(cacheKey('summaries', matchId), res.summaries);
    } catch {
      const cached = readOfflineCache<InningsSummaryRecord[]>(cacheKey('summaries', matchId));
      if (cached) setSummaries(cached);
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
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        localStorage.removeItem(STORAGE_TOKEN);
        localStorage.removeItem(STORAGE_USER);
        setToken(null);
        setUser(null);
        setMyPredictions([]);
      }
    }
  }, [matchId, token]);

  useEffect(() => {
    lastSeenSeqRef.current = 0;
    initialHydratedSeqRef.current = 0;
    void loadMatches();
    void loadBalls();
    void loadSummaries();
    void loadLeaderboard();
    void loadChat();
  }, [loadMatches, loadBalls, loadSummaries, loadLeaderboard, loadChat]);

  useEffect(() => {
    void loadMyPredictions();
  }, [loadMyPredictions]);

  useMatchSocket({
    matchId,
    lastSeenSeqRef,
    onStatusChange: (status) => {
      setConnectionStatus(status);
      if (status === 'live') {
        setOfflineCacheNotice(false);
      }
    },
    onBall: useCallback(
      (ball: BallRecord) => {
        setBalls((prev) => {
          const next = mergeBalls(prev, ball);
          writeOfflineCache(cacheKey('balls', matchId), next);
          return next;
        });
        if (ball.isWicket && ball.seq > initialHydratedSeqRef.current) {
          notifyWicket(ball);
        }
      },
      [matchId, notifyWicket]
    ),
    onCommentary: useCallback(
      (seq: number, commentary: string) => {
        setBalls((prev) => {
          const next = prev.map((b) => (b.seq === seq ? { ...b, commentary } : b));
          writeOfflineCache(cacheKey('balls', matchId), next);
          return next;
        });
      },
      [matchId]
    ),
    onChat: useCallback((message: ChatMessage) => {
      setChatMessages((prev) => {
        if (prev.some((m) => m.id === message.id)) return prev;
        return [...prev, message].slice(-80);
      });
    }, []),
    onLeaderboard: useCallback(
      (nextBoard: LeaderboardEntry[]) => {
        setLeaderboard(nextBoard);
        void loadMyPredictions();
      },
      [loadMyPredictions]
    ),
    onMatchUpdate: useCallback(
      (updated: MatchSummary) => {
        writeOfflineCache(cacheKey('match', matchId), updated);
        setMatch((prev) => {
          if (prev && prev.currentCycle !== updated.currentCycle) {
            void loadMyPredictions();
          }
          return updated;
        });
      },
      [loadMyPredictions, matchId]
    ),
    onInningsSummary: useCallback(
      (summary: InningsSummaryRecord) => {
        setSummaries((prev) => {
          const next = [summary, ...prev].slice(0, 4);
          writeOfflineCache(cacheKey('summaries', matchId), next);
          return next;
        });
      },
      [matchId]
    ),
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

  const handleSimulate = async (count = 1) => {
    if (!token) return;
    setSimulating(true);
    try {
      await api.simulateNextBall(matchId, token, count);
    } catch {
      // ignore; match state updates via WS
    } finally {
      setSimulating(false);
    }
  };

  const handleTabKeyDown = (
    e: React.KeyboardEvent<HTMLElement>,
    tabs: readonly MobileTab[],
    current: MobileTab
  ) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const idx = tabs.indexOf(current);
    const nextIdx =
      e.key === 'ArrowRight' ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
    setActiveTab(tabs[nextIdx]);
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

            <button
              type="button"
              className={`btn btn-sm ${wicketAlertsEnabled ? 'btn-accent' : 'btn-secondary'}`}
              onClick={() => void toggleWicketAlerts()}
              aria-pressed={wicketAlertsEnabled}
              title="Toggle browser push notifications for wickets"
            >
              {wicketAlertsEnabled ? '🔔 Wicket Alerts On' : '🔕 Wicket Alerts'}
            </button>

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
        {offlineCacheNotice && (
          <div className="banner banner-warn" role="status">
            Offline mode — showing your last cached scorecard and recent deliveries.
          </div>
        )}

        {wicketBanner && (
          <div className="banner banner-wicket" role="alert">
            🏏 {wicketBanner}
          </div>
        )}

        <Scoreboard
          match={match}
          balls={balls}
          loading={loadingMatch}
          error={matchError}
          onRetry={() => void loadMatches()}
          user={user}
          onSimulate={(count) => void handleSimulate(count)}
          simulating={simulating}
        />

        <nav
          className="mobile-tabs"
          role="tablist"
          aria-label="Match centre sections"
          onKeyDown={(e) => handleTabKeyDown(e, ['feed', 'predict', 'chat', 'ask'], activeTab)}
        >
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
              summaries={summaries}
              loading={loadingBalls}
              error={ballsError}
              onRetry={() => void loadBalls()}
            />
          </section>

          <section
            className={`card panel-card side-pane ${activeTab !== 'feed' ? 'mobile-active' : 'mobile-hidden'}`}
            aria-label="Interactive fan hub"
          >
            <div
              className="desktop-side-tabs"
              role="tablist"
              aria-label="Fan engagement panels"
              onKeyDown={(e) => handleTabKeyDown(e, ['predict', 'chat', 'ask'], sideTab)}
            >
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
