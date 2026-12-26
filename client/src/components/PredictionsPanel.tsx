import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type {
  LeaderboardEntry,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  User,
} from '../types';

interface PredictionsPanelProps {
  match: MatchSummary | null;
  user: User | null;
  token: string | null;
  myPredictions: PredictionRecord[];
  leaderboard: LeaderboardEntry[];
  loadingLeaderboard: boolean;
  leaderboardError: string | null;
  onRetryLeaderboard: () => void;
  onPredictionCreated: (pred: PredictionRecord) => void;
  onRequireAuth: () => void;
}

const BUCKETS: Array<{ value: PredictionBucket; label: string; hint: string }> = [
  { value: '0-5', label: '0–5 runs', hint: 'Tight bowling' },
  { value: '6-10', label: '6–10 runs', hint: 'Balanced over' },
  { value: '11+', label: '11+ runs', hint: 'Big hitting' },
];

export function PredictionsPanel({
  match,
  user,
  token,
  myPredictions,
  leaderboard,
  loadingLeaderboard,
  leaderboardError,
  onRetryLeaderboard,
  onPredictionCreated,
  onRequireAuth,
}: PredictionsPanelProps) {
  const defaultTarget = match?.openPredictionTarget ?? { innings: 1, over: 1 };
  const [selectedOver, setSelectedOver] = useState<number>(defaultTarget.over);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'ok'; text: string } | null>(null);

  useEffect(() => {
    setSelectedOver((prev) =>
      prev < defaultTarget.over || prev > (match?.oversPerInnings ?? 50) ? defaultTarget.over : prev
    );
  }, [defaultTarget.innings, defaultTarget.over, match?.oversPerInnings]);

  const target = {
    innings: defaultTarget.innings,
    over: selectedOver,
  };

  const maxOver = match?.oversPerInnings ?? 50;
  const upcomingOvers = Array.from(
    { length: Math.min(5, Math.max(1, maxOver - defaultTarget.over + 1)) },
    (_, idx) => defaultTarget.over + idx
  );

  const existingForTarget = myPredictions.find(
    (p) => p.innings === target.innings && p.over === target.over
  );

  const isCurrentOverLocked =
    match !== null &&
    defaultTarget.innings === match.currentInnings &&
    defaultTarget.over > match.currentOver;

  const handlePick = async (bucket: PredictionBucket) => {
    if (!token || !user) {
      onRequireAuth();
      return;
    }
    if (!match) return;

    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await api.submitPrediction(
        match.id,
        { innings: target.innings, over: target.over, bucket },
        token
      );
      onPredictionCreated(res.prediction);
      setFeedback({
        type: 'ok',
        text: `Locked in "${bucket}" for Innings ${target.innings}, Over ${target.over}!`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to submit prediction',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="panel-stack">
      <section className="subpanel" aria-labelledby="predict-heading">
        <div className="subpanel-header">
          <h3 id="predict-heading">
            Predict Innings {target.innings}, Over {target.over}
          </h3>
          <span className="pill">10 pts exact · 3 pts adjacent</span>
        </div>

        {isCurrentOverLocked && (
          <p className="lock-note">
            Over {match?.currentOver} is in play (locked). Predictions close when the 1st ball of an over is bowled.
          </p>
        )}

        {upcomingOvers.length > 1 && (
          <div className="over-selector-row">
            <label htmlFor="predict-over-select" className="muted">
              Target over:
            </label>
            <select
              id="predict-over-select"
              value={target.over}
              onChange={(e) => {
                setSelectedOver(Number(e.target.value));
                setFeedback(null);
              }}
              className="over-select"
            >
              {upcomingOvers.map((ov) => (
                <option key={ov} value={ov}>
                  Innings {target.innings} · Over {ov} {ov === defaultTarget.over ? '(Next Open)' : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        {!user && (
          <p className="muted">
            <button type="button" className="link-btn" onClick={onRequireAuth}>
              Log in or sign up
            </button>{' '}
            to predict runs for the next over and climb the leaderboard.
          </p>
        )}

        <div className="bucket-grid" role="group" aria-label="Over run buckets">
          {BUCKETS.map((b) => {
            const selected = existingForTarget?.bucket === b.value;
            return (
              <button
                key={b.value}
                type="button"
                className={`bucket-btn ${selected ? 'selected' : ''}`}
                disabled={submitting || Boolean(existingForTarget)}
                onClick={() => void handlePick(b.value)}
              >
                <span className="bucket-title">{b.label}</span>
                <span className="bucket-hint">{selected ? 'Your Pick' : b.hint}</span>
              </button>
            );
          })}
        </div>

        {feedback && (
          <p
            className={`banner ${feedback.type === 'error' ? 'banner-error' : 'banner-ok'}`}
            role="status"
          >
            {feedback.text}
          </p>
        )}

        {myPredictions.length > 0 && (
          <div className="my-preds">
            <h4>Your Predictions (This Cycle)</h4>
            <ul className="pred-history">
              {myPredictions.map((p) => (
                <li key={p.id} className="pred-row">
                  <span>
                    Inn {p.innings} · Over {p.over}: <strong>{p.bucket}</strong>
                  </span>
                  <span className="pred-status">
                    {p.scored
                      ? p.points === 10
                        ? '+10 pts (Exact)'
                        : p.points === 3
                          ? '+3 pts (Adjacent)'
                          : '0 pts'
                      : p.locked
                        ? 'Locked (in play)'
                        : 'Open'}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="subpanel" aria-labelledby="leaderboard-heading">
        <div className="subpanel-header">
          <h3 id="leaderboard-heading">Live Leaderboard</h3>
          <span className="muted">{leaderboard.length} fan(s)</span>
        </div>

        {loadingLeaderboard ? (
          <div className="skeleton skeleton-row" />
        ) : leaderboardError ? (
          <div className="state-box state-error" role="alert">
            <p>{leaderboardError}</p>
            <button type="button" className="btn btn-secondary" onClick={onRetryLeaderboard}>
              Retry
            </button>
          </div>
        ) : leaderboard.length === 0 ? (
          <div className="state-box">
            <p>No predictions scored or submitted yet. Be the first on the board!</p>
          </div>
        ) : (
          <div className="mini-table-wrap">
            <table className="stats-table">
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Fan</th>
                  <th scope="col">Exact</th>
                  <th scope="col">Pts</th>
                </tr>
              </thead>
              <tbody>
                {leaderboard.map((entry) => (
                  <tr key={entry.userId} className={entry.userId === user?.id ? 'row-me' : ''}>
                    <td>{entry.rank}</td>
                    <td>{entry.name}</td>
                    <td>{entry.exactHits}</td>
                    <td>
                      <strong>{entry.points}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
