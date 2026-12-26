import { useEffect, useState } from 'react';
import type { BallRecord, MatchSummary, User } from '../types';

interface ScoreboardProps {
  match: MatchSummary | null;
  balls: BallRecord[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  user: User | null;
  onSimulate: (count: number) => void;
  simulating: boolean;
}

function ballChipLabel(ball: BallRecord): { label: string; tone: string } {
  if (ball.isWicket) return { label: 'W', tone: 'chip-wicket' };
  if (ball.extrasType === 'wide') return { label: `Wd+${ball.extrasRuns}`, tone: 'chip-extra' };
  if (ball.extrasType === 'noball') return { label: `Nb+${ball.totalRuns}`, tone: 'chip-extra' };
  if (ball.runsOffBat === 6) return { label: '6', tone: 'chip-six' };
  if (ball.runsOffBat === 4) return { label: '4', tone: 'chip-four' };
  return { label: String(ball.totalRuns), tone: 'chip-run' };
}

export function Scoreboard({
  match,
  balls,
  loading,
  error,
  onRetry,
  user,
  onSimulate,
  simulating,
}: ScoreboardProps) {
  const [viewedInnings, setViewedInnings] = useState<number>(match?.currentInnings ?? 1);

  useEffect(() => {
    if (match) {
      setViewedInnings(match.currentInnings);
    }
  }, [match?.id, match?.currentCycle, match?.currentInnings]);

  if (loading) {
    return (
      <section className="card scoreboard-card" aria-label="Live scoreboard">
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-score" />
        <div className="skeleton skeleton-row" />
      </section>
    );
  }

  if (error) {
    return (
      <section className="card scoreboard-card" aria-label="Live scoreboard">
        <div className="state-box state-error" role="alert">
          <p>{error}</p>
          <button type="button" className="btn btn-secondary" onClick={onRetry}>
            Retry
          </button>
        </div>
      </section>
    );
  }

  if (!match) {
    return (
      <section className="card scoreboard-card" aria-label="Live scoreboard">
        <div className="state-box">
          <p>No active match found.</p>
        </div>
      </section>
    );
  }

  const activeInnings =
    match.innings.find((i) => i.innings === match.currentInnings) ?? match.innings[0];
  const displayedInnings =
    match.innings.find((i) => i.innings === viewedInnings) ?? activeInnings;
  const firstInnings = match.innings[0];

  const recentBalls = balls
    .filter((b) => b.cycle === match.currentCycle && b.innings === displayedInnings.innings)
    .slice(-10);

  const totalBallsInInnings = match.oversPerInnings * 6;
  const ballsRemaining = Math.max(0, totalBallsInInnings - activeInnings.legalBalls);
  const runsNeeded = match.target !== null ? Math.max(0, match.target - activeInnings.runs) : null;
  const requiredRunRate =
    runsNeeded !== null && ballsRemaining > 0
      ? Number((runsNeeded / (ballsRemaining / 6)).toFixed(2))
      : null;

  const liveAnnouncement = `${activeInnings.battingTeam} ${activeInnings.runs} for ${activeInnings.wickets} in ${activeInnings.overs} overs, run rate ${activeInnings.runRate}`;

  return (
    <section className="card scoreboard-card" aria-label="Live scoreboard">
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      <div className="score-top-row">
        <div>
          <span className="eyebrow">
            Match #{match.id.toUpperCase()} · Cycle {match.currentCycle} · {match.oversPerInnings}-Over Format · Innings {match.currentInnings}/2
          </span>
          <h2 className="match-title">
            {match.teamA} <span className="vs">vs</span> {match.teamB}
          </h2>
        </div>

        <div className="score-top-controls">
          {match.innings.length > 1 && (
            <div className="innings-switch" role="group" aria-label="Select innings scorecard">
              {match.innings.map((inn) => (
                <button
                  key={inn.innings}
                  type="button"
                  className={`btn btn-sm ${
                    displayedInnings.innings === inn.innings ? 'btn-primary' : 'btn-secondary'
                  }`}
                  onClick={() => setViewedInnings(inn.innings)}
                >
                  Inn {inn.innings}
                </button>
              ))}
            </div>
          )}

          {user?.role === 'admin' && (
            <div className="admin-sim-group">
              <button
                type="button"
                className="btn btn-accent btn-sm"
                onClick={() => onSimulate(1)}
                disabled={simulating}
              >
                {simulating ? 'Bowling…' : '+1 Ball'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onSimulate(6)}
                disabled={simulating}
                title="Admin: simulate 6 deliveries (1 over)"
              >
                +6 Balls
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="score-hero">
        <div className="score-main">
          <span className="batting-team">
            {displayedInnings.battingTeam}
            {displayedInnings.innings === match.currentInnings ? ' · Batting' : ' · Completed'}
          </span>
          <div className="score-digits">
            <span className="runs-wickets">
              {displayedInnings.runs}/{displayedInnings.wickets}
            </span>
            <span className="overs-tag">
              ({displayedInnings.overs} / {match.oversPerInnings} ov)
            </span>
          </div>
        </div>

        <div className="score-metrics">
          <div className="metric">
            <span className="metric-label">CRR</span>
            <span className="metric-value">{displayedInnings.runRate.toFixed(2)}</span>
          </div>
          {match.target !== null && (
            <div className="metric">
              <span className="metric-label">Target</span>
              <span className="metric-value">{match.target}</span>
            </div>
          )}
          {requiredRunRate !== null && match.currentInnings === 2 && (
            <div className="metric">
              <span className="metric-label">RRR</span>
              <span className="metric-value">{requiredRunRate.toFixed(2)}</span>
            </div>
          )}
          <div className="metric">
            <span className="metric-label">4s / 6s</span>
            <span className="metric-value">
              {displayedInnings.fours} / {displayedInnings.sixes}
            </span>
          </div>
        </div>
      </div>

      {match.currentInnings === 2 && firstInnings && runsNeeded !== null && (
        <p className="chase-note">
          {firstInnings.battingTeam} posted {firstInnings.runs}/{firstInnings.wickets} ({firstInnings.overs} ov) ·{' '}
          {activeInnings.battingTeam} need {runsNeeded} more run{runsNeeded === 1 ? '' : 's'} off {ballsRemaining} ball{ballsRemaining === 1 ? '' : 's'}
        </p>
      )}

      {(match.topScorer || match.topBowler || displayedInnings.lastWicket || displayedInnings.extrasTotal > 0) && (
        <div className="match-highlights-bar">
          {match.topScorer && (
            <span className="highlight-pill">
              Top Batter: <strong>{match.topScorer.name}</strong> {match.topScorer.runs}({match.topScorer.balls})
            </span>
          )}
          {match.topBowler && match.topBowler.wickets > 0 && (
            <span className="highlight-pill">
              Top Bowler: <strong>{match.topBowler.name}</strong> {match.topBowler.wickets}/{match.topBowler.runsConceded} ({match.topBowler.overs})
            </span>
          )}
          <span className="highlight-pill">
            Extras: <strong>{displayedInnings.extrasTotal}</strong>
            {displayedInnings.extrasBreakdown
              ? ` (wd ${displayedInnings.extrasBreakdown.wide}, nb ${displayedInnings.extrasBreakdown.noball}, b ${displayedInnings.extrasBreakdown.bye}, lb ${displayedInnings.extrasBreakdown.legbye})`
              : ''}
          </span>
          {displayedInnings.lastWicket && (
            <span className="highlight-pill">
              Last Wkt: <strong>{displayedInnings.lastWicket.batter}</strong> ({displayedInnings.lastWicket.wicketType ?? 'out'}, {displayedInnings.lastWicket.over} ov)
            </span>
          )}
        </div>
      )}

      <div className="recent-ribbon" aria-label="Recent deliveries">
        <span className="ribbon-label">Recent:</span>
        {recentBalls.length === 0 ? (
          <span className="muted">Waiting for first ball…</span>
        ) : (
          <div className="chips-row">
            {recentBalls.map((b) => {
              const { label, tone } = ballChipLabel(b);
              return (
                <span key={b.seq} className={`ball-chip ${tone}`} title={`Seq #${b.seq}`}>
                  {label}
                </span>
              );
            })}
          </div>
        )}
      </div>

      {displayedInnings.batters.length > 0 && (
        <div className="mini-tables">
          <div className="mini-table-wrap">
            <h3>Batters (Inn {displayedInnings.innings})</h3>
            <table className="stats-table">
              <thead>
                <tr>
                  <th scope="col">Batter</th>
                  <th scope="col">R</th>
                  <th scope="col">B</th>
                  <th scope="col">4s/6s</th>
                  <th scope="col">SR</th>
                </tr>
              </thead>
              <tbody>
                {displayedInnings.batters.slice(-6).map((b) => (
                  <tr key={b.name}>
                    <td>
                      {b.name} {b.out ? <span className="out-tag">({b.dismissal})</span> : '*'}
                    </td>
                    <td>{b.runs}</td>
                    <td>{b.balls}</td>
                    <td>
                      {b.fours}/{b.sixes}
                    </td>
                    <td>{b.strikeRate}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mini-table-wrap">
            <h3>Bowlers (Inn {displayedInnings.innings})</h3>
            <table className="stats-table">
              <thead>
                <tr>
                  <th scope="col">Bowler</th>
                  <th scope="col">O</th>
                  <th scope="col">R</th>
                  <th scope="col">W</th>
                  <th scope="col">Econ</th>
                </tr>
              </thead>
              <tbody>
                {displayedInnings.bowlers.slice(-5).map((bw) => (
                  <tr key={bw.name}>
                    <td>{bw.name}</td>
                    <td>{bw.overs}</td>
                    <td>{bw.runsConceded}</td>
                    <td>{bw.wickets}</td>
                    <td>{bw.economy}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
